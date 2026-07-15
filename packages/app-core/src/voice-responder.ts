import { extractionToQuote, type CallExtraction } from '@relaygrid/domain';
import type { CarrierResponder } from './cover-load-orchestrator';

/** Supplies the schema-validated extraction for a given negotiation round. */
export interface CallExtractionSource {
  extract(input: {
    carrierId: string;
    availabilityId: string;
    loadId: string;
    brokerOfferCents: number;
    round: number;
  }): CallExtraction;
}

/**
 * Adapts the voice agent's structured call extraction (spec §15.6/§26.3) into the
 * `CarrierResponder` the cover-load orchestrator negotiates against. It is the
 * production seam where the `voice-service` will plug in: the telephony agent
 * produces a transcript, the ai-gateway forces it through `CallExtractionSchema`,
 * and ONLY the validated `rateCents` on a quotable outcome becomes a negotiation
 * input (`extractionToQuote`, the §26.7 no-invented-facts guardrail). Until the
 * live voice-service exists, any `CallExtractionSource` (a recorded fixture, a
 * simulator) drives the exact same code path end to end.
 */
export class ExtractionResponder implements CarrierResponder {
  constructor(private readonly source: CallExtractionSource) {}

  quote(input: {
    carrierId: string;
    availabilityId: string;
    loadId: string;
    brokerOfferCents: number;
    round: number;
  }): number | null {
    const extraction = this.source.extract(input);
    return extractionToQuote(extraction);
  }
}
