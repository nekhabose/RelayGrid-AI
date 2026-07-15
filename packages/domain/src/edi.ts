import { ValidationError } from '@relaygrid/contracts';
import type { ShipmentStatus } from './shipment';

/**
 * EDI (ANSI X12) translation for freight (spec §25 / plan Phase 5). A pure,
 * DETERMINISTIC codec: parse an X12 interchange into segments, validate the
 * envelope (control-number and count integrity), and map the freight transaction
 * sets to domain facts — 204 Motor Carrier Load Tender → a load, 214 Shipment
 * Status Message → a tracking event — plus build a 990 Response to a Load Tender.
 *
 * No model ever interprets an interchange; a malformed envelope is rejected
 * rather than guessed at, and no transactional fact is invented (§26.7).
 */

// --- Delimiters + parsing --------------------------------------------------

export interface EdiDelimiters {
  element: string;
  segment: string;
  subElement: string;
}

export interface EdiSegment {
  tag: string;
  /** Elements after the tag (0-indexed: elements[0] is the first data element). */
  elements: string[];
}

export interface EdiTransactionSet {
  /** ST01 — e.g. "204", "214", "990". */
  id: string;
  /** ST02 — transaction set control number. */
  controlNumber: string;
  segments: EdiSegment[];
}

export interface ParsedInterchange {
  delimiters: EdiDelimiters;
  senderId: string;
  receiverId: string;
  interchangeControlNumber: string;
  groupControlNumbers: string[];
  transactionSets: EdiTransactionSet[];
}

/**
 * Parse a well-formed X12 interchange. The ISA header is fixed-width, so the
 * element separator is byte 3 and the segment terminator is byte 105 — the
 * canonical way to discover delimiters without out-of-band configuration.
 * Validates ISA↔IEA, GS↔GE, and ST↔SE control numbers and counts; any mismatch
 * throws (an interchange that fails integrity is never partially applied).
 */
export function parseX12(raw: string): ParsedInterchange {
  if (!raw || raw.slice(0, 3) !== 'ISA') {
    throw new ValidationError('EDI parse failed', ['interchange must begin with an ISA segment']);
  }
  const element = raw[3];
  // Byte 105 is the ISA segment terminator (ISA is a fixed 106-byte segment).
  const segment = raw[105];
  if (!element || !segment) {
    throw new ValidationError('EDI parse failed', ['could not determine ISA delimiters']);
  }
  const isa = raw.slice(0, 105).split(element);
  const subElement = isa[16] ?? ':';

  const rawSegments = raw
    .split(segment)
    .map((s) => s.replace(/[\r\n]+/g, '').trim())
    .filter((s) => s.length > 0);

  const segments: EdiSegment[] = rawSegments.map((s) => {
    const parts = s.split(element);
    return { tag: parts[0] ?? '', elements: parts.slice(1) };
  });

  const errors: string[] = [];
  const isaSeg = segments.find((s) => s.tag === 'ISA');
  const ieaSeg = segments.find((s) => s.tag === 'IEA');
  if (!isaSeg || !ieaSeg) errors.push('missing ISA/IEA envelope');
  const interchangeControlNumber = isaSeg?.elements[12]?.trim() ?? '';
  if (isaSeg && ieaSeg && interchangeControlNumber !== ieaSeg.elements[1]?.trim()) {
    errors.push('ISA/IEA control number mismatch');
  }

  // Walk functional groups (GS..GE) and transaction sets (ST..SE).
  const transactionSets: EdiTransactionSet[] = [];
  const groupControlNumbers: string[] = [];
  let inGroup = false;
  let groupCount = 0;
  let current: EdiTransactionSet | null = null;

  for (const seg of segments) {
    if (seg.tag === 'GS') {
      inGroup = true;
      groupCount = 0;
      groupControlNumbers.push(seg.elements[5]?.trim() ?? '');
    } else if (seg.tag === 'GE') {
      const declared = Number(seg.elements[0] ?? '0');
      if (declared !== groupCount) errors.push(`GE count ${declared} != ${groupCount} transaction sets`);
      if ((seg.elements[1]?.trim() ?? '') !== (groupControlNumbers.at(-1) ?? '')) {
        errors.push('GS/GE control number mismatch');
      }
      inGroup = false;
    } else if (seg.tag === 'ST') {
      current = { id: seg.elements[0]?.trim() ?? '', controlNumber: seg.elements[1]?.trim() ?? '', segments: [] };
    } else if (seg.tag === 'SE') {
      if (!current) {
        errors.push('SE without a matching ST');
      } else {
        // SE01 counts every segment ST..SE inclusive.
        const declared = Number(seg.elements[0] ?? '0');
        const actual = current.segments.length + 2;
        if (declared !== actual) errors.push(`SE count ${declared} != ${actual} for set ${current.id}`);
        if ((seg.elements[1]?.trim() ?? '') !== current.controlNumber) {
          errors.push('ST/SE control number mismatch');
        }
        transactionSets.push(current);
        if (inGroup) groupCount += 1;
        current = null;
      }
    } else if (current && seg.tag !== 'ISA' && seg.tag !== 'IEA' && seg.tag !== 'GS') {
      current.segments.push(seg);
    }
  }
  if (current) errors.push('ST without a matching SE');

  if (errors.length) throw new ValidationError('EDI envelope integrity failed', errors);

  return {
    delimiters: { element, segment, subElement },
    senderId: isaSeg?.elements[5]?.trim() ?? '',
    receiverId: isaSeg?.elements[7]?.trim() ?? '',
    interchangeControlNumber,
    groupControlNumbers,
    transactionSets,
  };
}

/** First segment with the given tag inside a transaction set. */
function seg(ts: EdiTransactionSet, tag: string): EdiSegment | undefined {
  return ts.segments.find((s) => s.tag === tag);
}

// --- 204 Motor Carrier Load Tender → load ---------------------------------

/** X12 equipment description codes (N7/N701-ish) → RelayGrid equipment types. */
export const EDI_EQUIPMENT_MAP: Record<string, string> = {
  TV: 'dry_van',
  TL: 'dry_van',
  CN: 'container',
  RR: 'reefer',
  RT: 'reefer',
  IR: 'reefer',
  FT: 'flatbed',
  FA: 'flatbed',
  ST: 'step_deck',
  PT: 'power_only',
};

/** A stop parsed from a 204 S5 loop. */
export interface EdiStop {
  sequence: number;
  /** LD = pickup/load, UL = delivery/unload. */
  kind: 'pickup' | 'delivery';
  city: string;
  state: string;
  /** Requested date/time as ISO-8601 when a G62 was present. */
  window: string | null;
}

export interface Edi204Load {
  shipmentId: string;
  scac: string;
  reference: string;
  equipment: string | null;
  weightLbs: number | null;
  rateCents: number | null;
  stops: EdiStop[];
  pickup: EdiStop | null;
  delivery: EdiStop | null;
}

function g62ToIso(dateEl?: string, timeEl?: string): string | null {
  if (!dateEl || !/^\d{8}$/.test(dateEl)) return null;
  const y = dateEl.slice(0, 4);
  const m = dateEl.slice(4, 6);
  const d = dateEl.slice(6, 8);
  const hh = timeEl && /^\d{4}$/.test(timeEl) ? timeEl.slice(0, 2) : '00';
  const mm = timeEl && /^\d{4}$/.test(timeEl) ? timeEl.slice(2, 4) : '00';
  return `${y}-${m}-${d}T${hh}:${mm}:00.000Z`;
}

/**
 * Map a 204 transaction set to a load tender. Reads the B2 (shipment id + SCAC),
 * the first L11 reference, N7 equipment, AT8 weight, L1 charge, and the S5/N4/G62
 * stop loops. Missing optional fields become null rather than being invented.
 */
export function mapEdi204ToLoad(ts: EdiTransactionSet): Edi204Load {
  if (ts.id !== '204') {
    throw new ValidationError('EDI mapping failed', [`expected a 204, got ${ts.id}`]);
  }
  const b2 = seg(ts, 'B2');
  const shipmentId = b2?.elements[3]?.trim() ?? '';
  const scac = b2?.elements[1]?.trim() ?? '';
  if (!shipmentId) throw new ValidationError('EDI 204 mapping failed', ['B2 shipment id missing']);

  const l11 = seg(ts, 'L11');
  const reference = l11?.elements[0]?.trim() ?? shipmentId;

  const n7 = seg(ts, 'N7');
  const eqCode = n7?.elements[10]?.trim().toUpperCase() ?? '';
  const equipment = EDI_EQUIPMENT_MAP[eqCode] ?? null;

  const at8 = seg(ts, 'AT8');
  const weightRaw = at8?.elements[2]?.trim();
  const weightLbs = weightRaw && !Number.isNaN(Number(weightRaw)) ? Math.round(Number(weightRaw)) : null;

  const l1 = seg(ts, 'L1');
  const rateRaw = l1?.elements[3]?.trim();
  const rateCents = rateRaw && !Number.isNaN(Number(rateRaw)) ? Math.round(Number(rateRaw) * 100) : null;

  // Walk S5 stop loops: each S5 opens a stop; N4/G62 that follow attach to it.
  const stops: EdiStop[] = [];
  let cur: EdiStop | null = null;
  for (const s of ts.segments) {
    if (s.tag === 'S5') {
      if (cur) stops.push(cur);
      const reason = (s.elements[1]?.trim() ?? '').toUpperCase();
      cur = {
        sequence: Number(s.elements[0] ?? stops.length + 1) || stops.length + 1,
        kind: reason === 'UL' ? 'delivery' : 'pickup',
        city: '',
        state: '',
        window: null,
      };
    } else if (cur && s.tag === 'N4') {
      cur.city = s.elements[0]?.trim() ?? '';
      cur.state = (s.elements[1]?.trim() ?? '').toUpperCase();
    } else if (cur && s.tag === 'G62') {
      cur.window = g62ToIso(s.elements[1]?.trim(), s.elements[3]?.trim());
    }
  }
  if (cur) stops.push(cur);

  return {
    shipmentId,
    scac,
    reference,
    equipment,
    weightLbs,
    rateCents,
    stops,
    pickup: stops.find((s) => s.kind === 'pickup') ?? null,
    delivery: stops.find((s) => s.kind === 'delivery') ?? null,
  };
}

// --- 214 Shipment Status Message → tracking event -------------------------

/**
 * X12 214 status/appointment reason codes (AT7-01) → shipment lifecycle status.
 * Codes not in this table are unmapped (the event is still recorded but does not
 * force a transition), so an unknown code never invents a status.
 */
export const EDI_214_STATUS_MAP: Record<string, ShipmentStatus> = {
  AF: 'in_transit', // Carrier departed pickup location with shipment
  X3: 'arrived_delivery', // Arrived at delivery location
  X1: 'arrived_pickup', // Arrived at pickup location
  X6: 'in_transit', // En route to delivery location
  AG: 'in_transit', // Estimated delivery
  D1: 'delivered', // Completed unloading at delivery location
  X4: 'arrived_delivery', // Arrived at delivery location (alt)
  CD: 'dispatched', // Carrier departed / dispatched
  AV: 'en_route_pickup', // Available / en route to pickup
  SD: 'delayed', // Shipment delayed
  OO: 'delayed', // Out of route / delayed
};

export interface Edi214Status {
  shipmentId: string;
  scac: string;
  statusCode: string;
  /** The mapped lifecycle status, or null if the code is unknown. */
  mappedStatus: ShipmentStatus | null;
  city: string | null;
  state: string | null;
  occurredAt: string | null;
}

/** Map a 214 transaction set to a tracking event. */
export function mapEdi214ToTracking(ts: EdiTransactionSet): Edi214Status {
  if (ts.id !== '214') {
    throw new ValidationError('EDI mapping failed', [`expected a 214, got ${ts.id}`]);
  }
  const b10 = seg(ts, 'B10');
  const shipmentId = b10?.elements[0]?.trim() || b10?.elements[1]?.trim() || '';
  const scac = b10?.elements[2]?.trim() ?? '';
  if (!shipmentId) throw new ValidationError('EDI 214 mapping failed', ['B10 shipment id missing']);

  const at7 = seg(ts, 'AT7');
  const statusCode = (at7?.elements[0]?.trim() ?? '').toUpperCase();
  const mappedStatus = EDI_214_STATUS_MAP[statusCode] ?? null;
  const occurredAt = g62ToIso(at7?.elements[4]?.trim(), at7?.elements[5]?.trim());

  const ms1 = seg(ts, 'MS1');
  const city = ms1?.elements[0]?.trim() || null;
  const state = ms1?.elements[1]?.trim()?.toUpperCase() || null;

  return { shipmentId, scac, statusCode, mappedStatus, city, state, occurredAt };
}

// --- 990 Response to a Load Tender (accept/decline) ------------------------

export interface Build990Input {
  senderId: string;
  receiverId: string;
  scac: string;
  shipmentId: string;
  /** true → accept the tender (B1 reservation action A); false → decline (D). */
  accept: boolean;
  controlNumber: string;
  /** CCYYMMDD; injected so the codec stays pure/deterministic. */
  date: string;
  delimiters?: Partial<EdiDelimiters>;
}

function pad(id: string, len: number): string {
  return id.slice(0, len).padEnd(len, ' ');
}

/**
 * Build a 990 Response to a Load Tender. B104 carries the reservation action
 * code: `A` accept, `D` decline. Deterministic — control numbers and date are
 * inputs, never generated here, so the same input serializes identically.
 */
export function buildEdi990(input: Build990Input): string {
  const el = input.delimiters?.element ?? '*';
  const sg = input.delimiters?.segment ?? '~';
  const sub = input.delimiters?.subElement ?? ':';
  const cn9 = pad(input.controlNumber, 9).replace(/ /g, '0').slice(0, 9);
  const isa = [
    'ISA', '00', pad('', 10), '00', pad('', 10),
    'ZZ', pad(input.senderId, 15), 'ZZ', pad(input.receiverId, 15),
    input.date.slice(2, 8), '0000', 'U', '00401', cn9, '0', 'P', sub,
  ].join(el);
  const gs = ['GS', 'GF', input.senderId, input.receiverId, input.date, '0000', input.controlNumber, 'X', '004010'].join(el);
  const st = ['ST', '990', input.controlNumber.padStart(4, '0')].join(el);
  const b1 = ['B1', input.scac, input.shipmentId, input.date, input.accept ? 'A' : 'D'].join(el);
  const se = ['SE', '3', input.controlNumber.padStart(4, '0')].join(el);
  const ge = ['GE', '1', input.controlNumber].join(el);
  const iea = ['IEA', '1', cn9].join(el);
  return [isa, gs, st, b1, se, ge, iea].map((s) => s + sg).join('');
}
