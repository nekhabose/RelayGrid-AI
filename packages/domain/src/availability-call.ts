import { z } from 'zod';

/**
 * Structured extraction from the FIRST voice call in load coverage — the carrier
 * availability call (spec §15.6 outcome taxonomy, §26.3, §27.3). This is a
 * distinct, earlier call than the negotiation call in `voice.ts`: it establishes
 * whether the carrier is a live coverage candidate, not a rate. As with every
 * voice seam, the agent's free-form transcript is NEVER trusted for a
 * transactional fact — the ai-gateway forces the model to emit this schema, and
 * only the validated result flows into `reduceToCoverageSignal` and downstream
 * coverage. Nullable slots stay null unless the carrier actually stated the fact
 * (§26.7 — the agent may not invent load, availability, or authority facts).
 */

export const AVAILABILITY_OUTCOMES = [
  'interested',
  'not_interested',
  'no_truck',
  'callback_requested',
  'wrong_dispatcher',
  'no_answer',
  'voicemail',
  'wrong_number',
  'opt_out',
] as const;

export type AvailabilityOutcome = (typeof AVAILABILITY_OUTCOMES)[number];

/** How the carrier wants the load details sent after the call (§17 messaging). */
export const FOLLOW_UP_CHANNELS = ['sms', 'email', 'none'] as const;
export type FollowUpChannel = (typeof FOLLOW_UP_CHANNELS)[number];

export const AvailabilityCallExtractionSchema = z.object({
  outcome: z.enum(AVAILABILITY_OUTCOMES),
  /** True/false only when the carrier clearly confirmed or denied a truck; else null. */
  truckAvailable: z.boolean().nullable(),
  /** Equipment the carrier offered (e.g. `dry_van`), or null if not stated. */
  equipmentType: z.string().nullable(),
  /** ISO 8601 pickup time the carrier committed to, or null unless concrete. */
  pickupAvailability: z.string().nullable(),
  /** Free-form delivery constraints the carrier mentioned (advisory only). */
  deliveryConstraints: z.string().default(''),
  /** Whether we reached the correct dispatcher/decision-maker, or null if unclear. */
  isCorrectDispatcher: z.boolean().nullable(),
  /** How the carrier wants details sent; `none` unless they asked for a channel. */
  followUpChannel: z.enum(FOLLOW_UP_CHANNELS).default('none'),
  /** The number/email for follow-up if the carrier provided one, else null. */
  followUpContact: z.string().nullable().default(null),
  /** 0..1 model confidence; low confidence forces human review (§24.1). */
  confidence: z.number().min(0).max(1),
  /** Operator-only free-form notes — never used as a transactional fact. */
  notes: z.string().default(''),
});

export type AvailabilityCallExtraction = z.infer<typeof AvailabilityCallExtractionSchema>;

/** Prompt id registered in the ai-gateway prompt registry for this extraction. */
export const AVAILABILITY_CALL_PROMPT_ID = 'voice.call.availability';

/**
 * The single downstream signal the availability call is allowed to produce:
 * whether this carrier is a live coverage candidate worth negotiating with. This
 * is the §26.7 guardrail expressed in code — coverage only proceeds when the
 * carrier is `interested` AND explicitly confirmed a truck. Every other outcome
 * (no_truck, not_interested, no_answer, voicemail, wrong_number, opt_out, …) — or
 * an `interested` outcome where `truckAvailable` was never actually confirmed —
 * yields a non-viable signal, so the agent can never manufacture capacity that
 * the carrier did not state.
 */
export interface CoverageSignal {
  /** Proceed to negotiation only when true. */
  viable: boolean;
  /** Carrier explicitly asked never to be contacted again (§17). Terminal. */
  optedOut: boolean;
  /** We did not reach the right dispatcher — requeue to another contact. */
  wrongContact: boolean;
  /** The equipment the carrier offered, when viable and stated. */
  equipmentType: string | null;
  /** ISO pickup time, only when the carrier committed to a concrete one. */
  pickupAvailability: string | null;
  reason: AvailabilityOutcome;
}

export function reduceToCoverageSignal(extraction: AvailabilityCallExtraction): CoverageSignal {
  const viable = extraction.outcome === 'interested' && extraction.truckAvailable === true;
  return {
    viable,
    optedOut: extraction.outcome === 'opt_out',
    wrongContact:
      extraction.outcome === 'wrong_dispatcher' ||
      extraction.outcome === 'wrong_number' ||
      extraction.isCorrectDispatcher === false,
    equipmentType: viable ? extraction.equipmentType : null,
    pickupAvailability: viable ? extraction.pickupAvailability : null,
    reason: extraction.outcome,
  };
}
