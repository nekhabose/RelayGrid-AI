import { z } from 'zod';

/**
 * Structured extraction from a voice call (spec §15.6 outcome taxonomy, §26.3).
 * The voice agent's free-form transcript is NEVER trusted for transactional
 * facts; instead the ai-gateway forces the model to emit this schema, and only
 * the validated result flows into negotiation/booking (§26.7 — the agent may not
 * invent load, rate, appointment, or authority facts). `rateCents` is null
 * unless the carrier actually quoted a number.
 */

export const CALL_OUTCOMES = [
  'interested',
  'not_interested',
  'counteroffer',
  'booked',
  'follow_up_requested',
  'no_answer',
  'voicemail',
  'wrong_number',
  'carrier_unavailable',
  'failed_verification',
  'human_transfer',
  'technical_failure',
  'opt_out',
] as const;

export type CallOutcome = (typeof CALL_OUTCOMES)[number];

export const CallExtractionSchema = z.object({
  outcome: z.enum(CALL_OUTCOMES),
  /** Quoted rate in integer cents, or null if none was stated. */
  rateCents: z.number().int().positive().nullable(),
  /** ISO date the carrier said the truck is available, or null. */
  availableDate: z.string().nullable(),
  equipmentConfirmed: z.boolean().nullable(),
  /** 0..1 model confidence; low confidence forces escalation (§24.1). */
  confidence: z.number().min(0).max(1),
  /** Free-form notes for the operator — never used as a transactional fact. */
  notes: z.string().default(''),
});

export type CallExtraction = z.infer<typeof CallExtractionSchema>;

/** Prompt id registered in the ai-gateway prompt registry for call extraction. */
export const CALL_EXTRACTION_PROMPT_ID = 'voice.call.extract';

/** Outcomes that may carry a bookable rate quote from the carrier. */
const QUOTABLE_OUTCOMES: readonly CallOutcome[] = ['interested', 'counteroffer', 'booked'];

/**
 * Reduce a schema-validated call extraction to the single transactional fact the
 * negotiation engine is allowed to consume: the carrier's asking rate in cents,
 * or `null` when no bookable number was stated. This is the §26.7 guardrail
 * expressed in code — a rate only crosses into negotiation when the carrier
 * actually quoted one on an interested/counteroffer/booked outcome. Every other
 * outcome (no_answer, voicemail, not_interested, opt_out, technical_failure, …)
 * yields `null`, so the agent can never invent a price, date, or authority fact.
 */
export function extractionToQuote(extraction: CallExtraction): number | null {
  if (!QUOTABLE_OUTCOMES.includes(extraction.outcome)) return null;
  return extraction.rateCents;
}
