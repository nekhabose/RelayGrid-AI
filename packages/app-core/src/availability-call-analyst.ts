import {
  AVAILABILITY_CALL_PROMPT_ID,
  AvailabilityCallExtractionSchema,
  reduceToCoverageSignal,
  type AvailabilityCallExtraction,
  type CoverageSignal,
} from '@relaygrid/domain';
import type { Logger } from '@relaygrid/contracts';
import type { ModelGateway } from '@relaygrid/ai-gateway';

/**
 * Turns a finished availability-call transcript into a schema-validated
 * extraction and the single downstream coverage signal (spec §15.6, §26.3,
 * §26.7). This is the availability-call analogue of `GatewayVoiceResponder`: it
 * forces the transcript through the ai-gateway with `AvailabilityCallExtractionSchema`
 * so the model output is validated at the boundary, never trusted free-form. If
 * the gateway fails or returns something invalid, it degrades to a safe
 * `no_answer`/zero-confidence result — a non-viable signal — rather than
 * inventing interest or capacity the carrier never stated.
 */

const AVAILABILITY_SYSTEM_PROMPT =
  'You are a freight carrier-availability call analyst. Read the call transcript ' +
  'and emit ONLY the JSON extraction. Rules: `truckAvailable` is null unless the ' +
  'carrier clearly confirmed or denied a truck; `pickupAvailability` is null unless ' +
  'the carrier stated a concrete date/time; `equipmentType` is null unless stated; ' +
  '`isCorrectDispatcher` is null unless it is clear whether you reached the right ' +
  'person; set `followUpChannel` only if the carrier asked for SMS or email. Never ' +
  'infer a fact the carrier did not state.';

/** The safe result used when extraction is impossible — a non-viable signal. */
export function noAnswerExtraction(): AvailabilityCallExtraction {
  return AvailabilityCallExtractionSchema.parse({
    outcome: 'no_answer',
    truckAvailable: null,
    equipmentType: null,
    pickupAvailability: null,
    isCorrectDispatcher: null,
    followUpContact: null,
    confidence: 0,
  });
}

export interface AvailabilityAnalysis {
  extraction: AvailabilityCallExtraction;
  signal: CoverageSignal;
}

export class AvailabilityCallAnalyst {
  constructor(
    private readonly gateway: ModelGateway,
    private readonly tenantId: string,
    private readonly logger?: Logger,
  ) {}

  async analyze(transcript: string): Promise<AvailabilityAnalysis> {
    let extraction: AvailabilityCallExtraction;
    try {
      const { data } = await this.gateway.structured<AvailabilityCallExtraction>({
        promptId: AVAILABILITY_CALL_PROMPT_ID,
        tenantId: this.tenantId,
        system: AVAILABILITY_SYSTEM_PROMPT,
        user: transcript,
        schema: AvailabilityCallExtractionSchema,
        maxTokens: 500,
        temperature: 0,
      });
      extraction = data;
    } catch (err) {
      this.logger?.warn('availability extraction failed; treating call as no-answer', {
        tenantId: this.tenantId,
        error: err instanceof Error ? err.message : String(err),
      });
      extraction = noAnswerExtraction();
    }
    return { extraction, signal: reduceToCoverageSignal(extraction) };
  }
}
