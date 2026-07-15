import { describe, it, expect } from 'vitest';
import { ValidationError } from '@relaygrid/contracts';
import {
  buildEdi990,
  mapEdi204ToLoad,
  mapEdi214ToTracking,
  parseX12,
} from './edi';

const EL = '*';
const SG = '~';
const SUB = ':';

function pad(s: string, n: number): string {
  return s.slice(0, n).padEnd(n, ' ');
}

/** Assert parseX12 rejects `raw` with a detail matching `re`. */
function expectEdiError(raw: string, re: RegExp): void {
  try {
    parseX12(raw);
    throw new Error('expected parseX12 to throw');
  } catch (e) {
    expect(e).toBeInstanceOf(ValidationError);
    const details = (e as ValidationError).details as string[];
    expect(details.join(' | ')).toMatch(re);
  }
}

/** A valid fixed-width 105-char ISA header (element sep at byte 3). */
function isa(cn9: string): string {
  return [
    'ISA', '00', pad('', 10), '00', pad('', 10),
    'ZZ', pad('SENDER', 15), 'ZZ', pad('RECV', 15),
    '260715', '0000', 'U', '00401', cn9, '0', 'P', SUB,
  ].join(EL);
}

/** Wrap data segments in a valid ISA/GS/ST..SE/GE/IEA envelope. */
function interchange(stId: string, dataSegments: string[][]): string {
  const cn9 = '000000001';
  const gs = ['GS', 'SM', 'SENDER', 'RECV', '20260715', '0000', '1', 'X', '004010'].join(EL);
  const st = ['ST', stId, '0001'].join(EL);
  const body = dataSegments.map((s) => s.join(EL));
  const se = ['SE', String(body.length + 2), '0001'].join(EL);
  const ge = ['GE', '1', '1'].join(EL);
  const iea = ['IEA', '1', cn9].join(EL);
  return [isa(cn9), gs, st, ...body, se, ge, iea].map((s) => s + SG).join('');
}

describe('X12 parser (§25)', () => {
  it('discovers delimiters and validates the envelope', () => {
    const raw = interchange('204', [['B2', '', 'SCAC1', '', 'SHIP123']]);
    const parsed = parseX12(raw);
    expect(parsed.delimiters).toEqual({ element: '*', segment: '~', subElement: ':' });
    expect(parsed.senderId).toBe('SENDER');
    expect(parsed.interchangeControlNumber).toBe('000000001');
    expect(parsed.transactionSets).toHaveLength(1);
    expect(parsed.transactionSets[0].id).toBe('204');
  });

  it('rejects a non-ISA interchange', () => {
    expect(() => parseX12('GS*..')).toThrow(ValidationError);
  });

  it('rejects a mismatched SE segment count', () => {
    // Hand-build with a wrong SE count.
    const cn9 = '000000001';
    const raw = [
      isa(cn9),
      ['GS', 'SM', 'SENDER', 'RECV', '20260715', '0000', '1', 'X', '004010'].join(EL),
      ['ST', '204', '0001'].join(EL),
      ['B2', '', 'SCAC1', '', 'SHIP123'].join(EL),
      ['SE', '9', '0001'].join(EL), // wrong count (should be 3)
      ['GE', '1', '1'].join(EL),
      ['IEA', '1', cn9].join(EL),
    ].map((s) => s + SG).join('');
    expectEdiError(raw, /SE count/);
  });

  it('rejects an ISA/IEA control-number mismatch', () => {
    const raw = [
      isa('000000001'),
      ['GS', 'SM', 'SENDER', 'RECV', '20260715', '0000', '1', 'X', '004010'].join(EL),
      ['ST', '204', '0001'].join(EL),
      ['B2', '', 'SCAC1', '', 'SHIP123'].join(EL),
      ['SE', '3', '0001'].join(EL),
      ['GE', '1', '1'].join(EL),
      ['IEA', '1', '000000999'].join(EL), // mismatch
    ].map((s) => s + SG).join('');
    expectEdiError(raw, /control number mismatch/);
  });
});

describe('204 Load Tender → load (§25)', () => {
  it('maps shipment id, equipment, weight, rate and stops', () => {
    const raw = interchange('204', [
      ['B2', '', 'SCAC1', '', 'SHIP123'],
      ['L11', 'REF-EDI-1', 'CN'],
      ['N7', '', 'TRL1', '', '', '', '', '', '', '', '', 'TV'],
      ['AT8', 'G', 'L', '42000'],
      ['L1', '', '', '', '2100.00'],
      ['S5', '1', 'LD'],
      ['N4', 'Chicago', 'IL', '60601'],
      ['G62', '10', '20260716', '1', '0800'],
      ['S5', '2', 'UL'],
      ['N4', 'Dallas', 'TX', '75201'],
      ['G62', '10', '20260718', '1', '1600'],
    ]);
    const load = mapEdi204ToLoad(parseX12(raw).transactionSets[0]);
    expect(load.shipmentId).toBe('SHIP123');
    expect(load.scac).toBe('SCAC1');
    expect(load.reference).toBe('REF-EDI-1');
    expect(load.equipment).toBe('dry_van');
    expect(load.weightLbs).toBe(42000);
    expect(load.rateCents).toBe(210000);
    expect(load.stops).toHaveLength(2);
    expect(load.pickup).toMatchObject({ city: 'Chicago', state: 'IL', kind: 'pickup' });
    expect(load.pickup?.window).toBe('2026-07-16T08:00:00.000Z');
    expect(load.delivery).toMatchObject({ city: 'Dallas', state: 'TX', kind: 'delivery' });
  });

  it('leaves unknown equipment and absent fields null rather than inventing them', () => {
    const raw = interchange('204', [['B2', '', 'SCAC1', '', 'SHIP999']]);
    const load = mapEdi204ToLoad(parseX12(raw).transactionSets[0]);
    expect(load.equipment).toBeNull();
    expect(load.weightLbs).toBeNull();
    expect(load.rateCents).toBeNull();
    expect(load.reference).toBe('SHIP999');
  });

  it('throws when the B2 shipment id is missing', () => {
    const raw = interchange('204', [['B2', '', 'SCAC1']]);
    expect(() => mapEdi204ToLoad(parseX12(raw).transactionSets[0])).toThrow(ValidationError);
  });
});

describe('214 Shipment Status → tracking event (§25)', () => {
  it('maps a known status code to a lifecycle status', () => {
    const raw = interchange('214', [
      ['B10', 'SHIP123', '', 'SCAC1'],
      ['AT7', 'X1', '', '', '', '20260716', '0830'],
      ['MS1', 'Chicago', 'IL'],
    ]);
    const ev = mapEdi214ToTracking(parseX12(raw).transactionSets[0]);
    expect(ev.shipmentId).toBe('SHIP123');
    expect(ev.statusCode).toBe('X1');
    expect(ev.mappedStatus).toBe('arrived_pickup');
    expect(ev.city).toBe('Chicago');
    expect(ev.state).toBe('IL');
    expect(ev.occurredAt).toBe('2026-07-16T08:30:00.000Z');
  });

  it('records an unknown status code without inventing a status', () => {
    const raw = interchange('214', [['B10', 'SHIP123', '', 'SCAC1'], ['AT7', 'ZZ']]);
    const ev = mapEdi214ToTracking(parseX12(raw).transactionSets[0]);
    expect(ev.statusCode).toBe('ZZ');
    expect(ev.mappedStatus).toBeNull();
  });
});

describe('990 Response to Load Tender (§25)', () => {
  it('builds an accept response that round-trips through the parser', () => {
    const out = buildEdi990({
      senderId: 'RELAYGRID', receiverId: 'SHIPPERX', scac: 'SCAC1',
      shipmentId: 'SHIP123', accept: true, controlNumber: '77', date: '20260715',
    });
    const parsed = parseX12(out);
    const ts = parsed.transactionSets[0];
    expect(ts.id).toBe('990');
    const b1 = ts.segments.find((s) => s.tag === 'B1');
    expect(b1?.elements[3]).toBe('A'); // accept
  });

  it('encodes a decline as reservation action D', () => {
    const out = buildEdi990({
      senderId: 'RELAYGRID', receiverId: 'SHIPPERX', scac: 'SCAC1',
      shipmentId: 'SHIP123', accept: false, controlNumber: '78', date: '20260715',
    });
    const ts = parseX12(out).transactionSets[0];
    expect(ts.segments.find((s) => s.tag === 'B1')?.elements[3]).toBe('D');
  });
});
