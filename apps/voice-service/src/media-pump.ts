/**
 * Turns the continuous inbound μ-law media frames Twilio streams into discrete
 * caller "utterances" for STT. This first cut segments on a silence gap: every
 * media frame resets a debounce timer, and when the caller pauses for
 * `silenceMs` the buffered audio is flushed as one utterance. It is deliberately
 * simple — production tuning would add energy-based VAD and barge-in — but it is
 * a correct, self-contained seam, and `flush()` is directly testable.
 */
export class SilenceSegmenter {
  private chunks: Buffer[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly onUtterance: (audio: Buffer) => void,
    private readonly silenceMs = 800,
  ) {}

  /** Feed one base64 μ-law media payload from a Twilio `media` frame. */
  push(payloadBase64: string): void {
    if (payloadBase64) this.chunks.push(Buffer.from(payloadBase64, 'base64'));
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.silenceMs);
  }

  /** Emit the buffered audio as one utterance (no-op when nothing buffered). */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.chunks.length === 0) return;
    const audio = Buffer.concat(this.chunks);
    this.chunks = [];
    this.onUtterance(audio);
  }

  /** Stop the timer without emitting (call on hangup). */
  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.chunks = [];
  }
}
