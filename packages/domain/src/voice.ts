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
