/**
 * Display helpers for use case 1 — carrier availability calls. Pure and
 * unit-testable: turns a `CarrierCall` record from the API into the fields the
 * console renders, and maps an outcome to a status tone. No React here.
 */
import type { Tone } from './format';

export interface AvailabilityExtractionView {
  outcome: string;
  truckAvailable: boolean | null;
  equipmentType: string | null;
  pickupAvailability: string | null;
  deliveryConstraints?: string;
  isCorrectDispatcher: boolean | null;
  followUpChannel?: string;
  followUpContact?: string | null;
  confidence: number;
  notes?: string;
}

export interface CarrierCallView {
  id: string;
  status: string;
  outcome: string | null;
  correlationId: string;
  startedAt: string;
  completedAt: string | null;
  extraction: AvailabilityExtractionView | null;
}

/** Map a call outcome to a UI tone (green = coverage candidate). */
export function outcomeTone(outcome: string | null): Tone {
  switch (outcome) {
    case 'interested':
      return 'success';
    case 'not_interested':
    case 'no_truck':
    case 'opt_out':
    case 'wrong_number':
      return 'danger';
    case 'callback_requested':
    case 'wrong_dispatcher':
    case 'voicemail':
    case 'no_answer':
      return 'warn';
    default:
      return 'neutral';
  }
}

/** Is this call a live coverage candidate? Mirrors the domain coverage signal. */
export function isViable(view: CarrierCallView): boolean {
  return view.extraction?.outcome === 'interested' && view.extraction.truckAvailable === true;
}

/** Human-readable summary rows for a settled call's extraction. */
export function summarizeExtraction(e: AvailabilityExtractionView): Array<[string, string]> {
  const yesNo = (v: boolean | null): string => (v === null ? 'Unclear' : v ? 'Yes' : 'No');
  const rows: Array<[string, string]> = [
    ['Truck available', yesNo(e.truckAvailable)],
    ['Equipment', e.equipmentType ?? '—'],
    ['Pickup', e.pickupAvailability ?? '—'],
    ['Right dispatcher', yesNo(e.isCorrectDispatcher)],
    ['Follow-up', e.followUpChannel && e.followUpChannel !== 'none' ? e.followUpChannel.toUpperCase() : '—'],
    ['Confidence', `${Math.round(e.confidence * 100)}%`],
  ];
  if (e.deliveryConstraints) rows.push(['Delivery notes', e.deliveryConstraints]);
  return rows;
}
