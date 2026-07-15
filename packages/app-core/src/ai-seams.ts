import {
  CALL_EXTRACTION_PROMPT_ID,
  CallExtractionSchema,
  extractionToQuote,
  type CallExtraction,
} from '@relaygrid/domain';
import type { Logger } from '@relaygrid/contracts';
import type { ModelGateway } from '@relaygrid/ai-gateway';
import type { CarrierResponder } from './cover-load-orchestrator';

/**
 * The seams where the deterministic core consults a real model (Workstream G2.1).
 * Every call goes through the `ModelGateway` (redaction, prompt-registry,
 * fallback, usage accounting, and — for extraction — schema validation), never a
 * vendor SDK directly. The model is confined to two advisory/extraction roles; it
 * never decides eligibility, rank, or whether to book (plan: "AI proposes, domain
 * executes").
 */

/**
 * Natural-language match explanations (spec §4.7 / plan Epic 1.5). Returns a
 * closure matching `MatchingOptions.explain`. It is strictly advisory: the
 * matching service already ignores a thrown/failed explanation, so a model
 * outage never blocks matching.
 */
export function buildMatchExplainer(
  gateway: ModelGateway,
  tenantId: string,
): (inputs: Record<string, unknown>) => Promise<string> {
  return async (inputs) => {
    const result = await gateway.complete({
      promptId: 'match.explain',
      tenantId,
      system:
        'You explain freight carrier match rankings to a broker in one concise sentence. ' +
        'Use only the provided scoring inputs; never invent facts.',
      user: JSON.stringify(inputs),
      maxTokens: 120,
      temperature: 0,
    });
    return result.text.trim();
  };
}

/**
 * Supplies the raw call transcript for a negotiation round — the telephony seam.
 * In production the voice-service streams a live call to this; in tests a fixture
 * transcript drives the exact same extraction path.
 */
export interface CallTranscriptSource {
  transcript(input: {
    carrierId: string;
    availabilityId: string;
    loadId: string;
    brokerOfferCents: number;
    round: number;
  }): Promise<string> | string;
}

/**
 * The production replacement for the fixture `ExtractionResponder` (spec §15.6,
 * §26.3, §26.7). It runs the real pipeline: obtain the call transcript, force it
 * through the ai-gateway with `CallExtractionSchema` (so the model output is
 * schema-validated, never free-form), then reduce the validated extraction to the
 * one transactional fact negotiation may consume — the carrier's asking rate, or
 * `null`. If the model returns something invalid or the gateway fails, the
 * negotiation round is treated as "no answer" (`null`) rather than inventing a
 * price, preserving the no-invented-facts guarantee.
 */
export class GatewayVoiceResponder implements CarrierResponder {
  constructor(
    private readonly gateway: ModelGateway,
    private readonly source: CallTranscriptSource,
    private readonly tenantId: string,
    private readonly logger?: Logger,
  ) {}

  async quote(input: {
    carrierId: string;
    availabilityId: string;
    loadId: string;
    brokerOfferCents: number;
    round: number;
  }): Promise<number | null> {
    let extraction: CallExtraction;
    try {
      const transcript = await this.source.transcript(input);
      const { data } = await this.gateway.structured<CallExtraction>({
        promptId: CALL_EXTRACTION_PROMPT_ID,
        tenantId: this.tenantId,
        system:
          'You are a freight negotiation call analyst. Read the transcript and emit ONLY ' +
          'the JSON extraction. rateCents is null unless the carrier stated a numeric rate.',
        user: transcript,
        schema: CallExtractionSchema,
        maxTokens: 400,
        temperature: 0,
      });
      extraction = data;
    } catch (err) {
      // A failed/invalid extraction is a non-quote, never an invented price.
      this.logger?.warn('voice extraction failed; treating round as no-answer', {
        carrierId: input.carrierId,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
    return extractionToQuote(extraction);
  }
}
