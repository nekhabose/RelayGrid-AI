/**
 * The availability-call script as a deterministic finite-state machine (spec
 * §27.3). It sequences the questions that collect the seven facts the outcome
 * contract needs — correct dispatcher, interest, truck + equipment, pickup,
 * delivery constraints, and follow-up channel — and every line is a template
 * grounded ONLY in the load facts passed in, so the agent can never state a load
 * detail that is not true. Model phrasing is an optional nicety layered on top
 * via `phraser`; if it fails or is absent, the deterministic template is used, so
 * the FSM is fully exercisable with no model at all.
 *
 * The FSM only SEQUENCES the conversation and detects an obvious graceful exit
 * (hard no / opt-out / wrong number). It does NOT decide the transactional
 * outcome — that is the analyst's job over the full transcript (§26.7).
 */

export const DIALOGUE_STEPS = [
  'greet_confirm_dispatcher',
  'pitch_interest',
  'ask_truck_equipment',
  'ask_pickup',
  'ask_delivery',
  'ask_followup',
  'close',
] as const;

export type DialogueStep = (typeof DIALOGUE_STEPS)[number];

export interface LoadContext {
  brokerName: string;
  equipmentLabel: string; // human label, e.g. "dry van"
  originCity: string;
  originState: string;
  destinationCity: string;
  destinationState: string;
  /** Human phrase for pickup timing, e.g. "tomorrow morning". */
  pickupWhen: string;
}

export interface DialogueTurn {
  step: DialogueStep;
  agentLine: string;
  /** True when the call should end after this line (normal or early exit). */
  done: boolean;
  /** True when the call is ending early because the carrier bowed out. */
  earlyExit: boolean;
}

/** Optional model rephraser; must not add facts. Errors fall back to the template. */
export type LinePhraser = (line: string, step: DialogueStep) => Promise<string> | string;

/** Phrases that end the call gracefully without walking the remaining questions. */
const EARLY_EXIT_PATTERNS = [
  /\bnot interested\b/i,
  /\bno thanks?\b/i,
  /\bwrong number\b/i,
  /\bdon'?t call\b/i,
  /\bremove me\b/i,
  /\btake me off\b/i,
  /\bstop calling\b/i,
];

export function looksLikeEarlyExit(utterance: string): boolean {
  return EARLY_EXIT_PATTERNS.some((re) => re.test(utterance));
}

export class AvailabilityCallDialogue {
  private index = -1;

  constructor(
    private readonly load: LoadContext,
    private readonly phraser?: LinePhraser,
  ) {}

  /** The opening line (advances into the first step). */
  async open(): Promise<DialogueTurn> {
    this.index = 0;
    return this.turnForCurrent(false);
  }

  /**
   * Given the carrier's reply to the current step, produce the next line. Ends
   * the call early (with a polite close) when the carrier clearly bows out.
   */
  async next(carrierReply: string): Promise<DialogueTurn> {
    if (looksLikeEarlyExit(carrierReply)) {
      this.index = DIALOGUE_STEPS.indexOf('close');
      return this.turnForCurrent(true);
    }
    this.index = Math.min(this.index + 1, DIALOGUE_STEPS.length - 1);
    return this.turnForCurrent(false);
  }

  private async turnForCurrent(earlyExit: boolean): Promise<DialogueTurn> {
    // `index` is always clamped into range by open()/next(), so this is defined.
    const step = DIALOGUE_STEPS[this.index]!;
    const template = earlyExit && step === 'close' ? this.earlyCloseLine() : this.lineFor(step);
    const agentLine = await this.phrase(template, step);
    return { step, agentLine, done: step === 'close', earlyExit };
  }

  private async phrase(line: string, step: DialogueStep): Promise<string> {
    if (!this.phraser) return line;
    try {
      const phrased = await this.phraser(line, step);
      return phrased.trim() || line;
    } catch {
      // Phrasing is advisory — never fail the call over it (cf. buildMatchExplainer).
      return line;
    }
  }

  private lineFor(step: DialogueStep): string {
    const l = this.load;
    switch (step) {
      case 'greet_confirm_dispatcher':
        return `Hi, this is ${l.brokerName} calling about a ${l.equipmentLabel} load from ${l.originCity} to ${l.destinationCity}. Am I speaking with the dispatcher who covers this lane?`;
      case 'pitch_interest':
        return `Great. It's a ${l.equipmentLabel} from ${l.originCity}, ${l.originState} to ${l.destinationCity}, ${l.destinationState}, picking up ${l.pickupWhen}. Is that something you'd be interested in?`;
      case 'ask_truck_equipment':
        return `Do you have a ${l.equipmentLabel} available for it?`;
      case 'ask_pickup':
        return `Can you make the pickup ${l.pickupWhen}?`;
      case 'ask_delivery':
        return `Are there any delivery constraints on your end I should note?`;
      case 'ask_followup':
        return `Would you like me to send the full details over by text or email?`;
      case 'close':
        return `Perfect — I'll get those details over to you. Thanks for your time!`;
    }
  }

  private earlyCloseLine(): string {
    return `No problem at all — thanks for your time, and have a good one.`;
  }
}
