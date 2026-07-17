import type {
  AvailabilityAnalysis,
  AvailabilityCallAnalyst,
  AvailabilityCallDialogue,
  DialogueTurn,
} from '@relaygrid/app-core';

/**
 * Per-call state machine for a LIVE availability call (the real-time counterpart
 * of `AvailabilityCallSession`). Where the session consumes a fixed list of
 * carrier replies, the controller is fed caller utterances incrementally as
 * streaming STT produces them, synthesizes each agent line to audio, and — on
 * hangup — runs the analyst over the accumulated transcript. It contains no
 * socket or audio-timing code, so it is unit-testable with fakes; `server.ts`
 * supplies the real `synthesize`/`sendAudio` and pumps utterances into it.
 */

export interface LiveCallHooks {
  /** TTS: turn an agent line into (ideally μ-law 8k) audio bytes. */
  synthesize(line: string): Promise<Buffer>;
  /** Send synthesized audio to the caller (Twilio media frames). */
  sendAudio(audio: Buffer): void | Promise<void>;
}

export class LiveCallController {
  private readonly transcriptLines: string[] = [];
  private turn: DialogueTurn | null = null;
  private settled = false;

  constructor(
    private readonly dialogue: AvailabilityCallDialogue,
    private readonly analyst: AvailabilityCallAnalyst,
    private readonly hooks: LiveCallHooks,
  ) {}

  /** Speak the opening line. Call once when the media stream starts. */
  async begin(): Promise<void> {
    this.turn = await this.dialogue.open();
    await this.say(this.turn.agentLine);
  }

  /** Feed one finished caller utterance; advances the script and replies. */
  async onCallerUtterance(text: string): Promise<void> {
    const utterance = text.trim();
    if (!utterance || !this.turn || this.turn.done) return;
    this.transcriptLines.push(`Carrier: ${utterance}`);
    this.turn = await this.dialogue.next(utterance);
    await this.say(this.turn.agentLine);
  }

  /** True once the dialogue has reached its closing line. */
  get isComplete(): boolean {
    return this.turn?.done ?? false;
  }

  /** The transcript accumulated so far (Agent:/Carrier: lines). */
  get transcript(): string {
    return this.transcriptLines.join('\n');
  }

  /**
   * Settle the call: run the analyst over the full transcript and return the
   * schema-validated extraction + coverage signal. Idempotent — a duplicate
   * hangup returns the same safe path rather than re-charging the model twice.
   */
  async finish(): Promise<AvailabilityAnalysis> {
    this.settled = true;
    return this.analyst.analyze(this.transcript);
  }

  get isSettled(): boolean {
    return this.settled;
  }

  private async say(line: string): Promise<void> {
    this.transcriptLines.push(`Agent: ${line}`);
    const audio = await this.hooks.synthesize(line);
    await this.hooks.sendAudio(audio);
  }
}
