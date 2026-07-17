import type { AvailabilityCallDialogue } from './availability-call-dialogue';
import type { AvailabilityAnalysis, AvailabilityCallAnalyst } from './availability-call-analyst';

/**
 * Orchestrates one availability call end to end: walk the dialogue FSM, speak
 * each agent line, accumulate the full transcript, then run the analyst to
 * produce the schema-validated extraction and coverage signal (spec §27.3).
 *
 * The session is transport-agnostic: it consumes carrier replies from any source
 * and speaks through any `Speaker`. In production the voice-service feeds replies
 * from streaming STT and implements `Speaker` with streaming TTS over the Twilio
 * media socket; in tests a fixture list of replies and a capturing `Speaker`
 * drive the identical path — the "simulate first" harness (§6 of the use-case
 * doc) and the live runtime share exactly this code.
 */

export interface Speaker {
  speak(line: string): Promise<void> | void;
}

/** A `Speaker` that just records what was said — the test/simulation sink. */
export class TranscriptSpeaker implements Speaker {
  readonly spokenLines: string[] = [];
  speak(line: string): void {
    this.spokenLines.push(line);
  }
}

export interface CallSessionResult {
  transcript: string;
  analysis: AvailabilityAnalysis;
  /** Number of carrier replies consumed. */
  repliesConsumed: number;
}

export class AvailabilityCallSession {
  constructor(
    private readonly dialogue: AvailabilityCallDialogue,
    private readonly analyst: AvailabilityCallAnalyst,
    private readonly speaker: Speaker,
  ) {}

  async run(carrierReplies: Iterable<string>): Promise<CallSessionResult> {
    const lines: string[] = [];
    const replies = [...carrierReplies];
    let consumed = 0;

    let turn = await this.dialogue.open();
    await this.emit(lines, turn.agentLine);

    while (!turn.done) {
      const reply = consumed < replies.length ? replies[consumed++]! : '';
      lines.push(`Carrier: ${reply}`);
      turn = await this.dialogue.next(reply);
      await this.emit(lines, turn.agentLine);
    }

    const transcript = lines.join('\n');
    const analysis = await this.analyst.analyze(transcript);
    return { transcript, analysis, repliesConsumed: consumed };
  }

  private async emit(lines: string[], agentLine: string): Promise<void> {
    lines.push(`Agent: ${agentLine}`);
    await this.speaker.speak(agentLine);
  }
}
