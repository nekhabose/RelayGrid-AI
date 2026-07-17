import { httpRequest } from './http';
import type { HealthStatus, SpeechToText, TranscriptionResult } from './types';

/**
 * Deepgram speech-to-text adapter (spec §15 voice pipeline). Dependency-free: it
 * POSTs raw caller audio to Deepgram's prerecorded `/v1/listen` endpoint and
 * reads the top alternative. Twilio media is 8 kHz μ-law, so the defaults match
 * a Twilio Media Streams inbound track; inject `fetchImpl` to exercise it against
 * a fake server with no vendor account. Wrap in the platform `CircuitBreaker` at
 * the composition root, like every other vendor adapter.
 */
export interface DeepgramOptions {
  apiKey: string;
  /** Defaults to Deepgram; a fake server URL in tests. */
  baseUrl?: string;
  /** Deepgram model, e.g. `nova-2-phonecall` (tuned for telephony). */
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface DeepgramResponse {
  results?: {
    channels?: Array<{
      alternatives?: Array<{ transcript?: string; confidence?: number }>;
    }>;
  };
}

export class DeepgramSpeechToText implements SpeechToText {
  readonly name = 'deepgram-stt';
  private readonly opts: Required<Omit<DeepgramOptions, 'fetchImpl'>> & { fetchImpl?: typeof fetch };

  constructor(options: DeepgramOptions) {
    this.opts = {
      apiKey: options.apiKey,
      baseUrl: options.baseUrl ?? 'https://api.deepgram.com',
      model: options.model ?? 'nova-2-phonecall',
      timeoutMs: options.timeoutMs ?? 15_000,
      fetchImpl: options.fetchImpl,
    };
  }

  async transcribe(
    audio: Buffer,
    opts: { encoding?: string; sampleRateHz?: number } = {},
  ): Promise<TranscriptionResult> {
    const params = new URLSearchParams({
      model: this.opts.model,
      encoding: opts.encoding ?? 'mulaw',
      sample_rate: String(opts.sampleRateHz ?? 8000),
      punctuate: 'true',
    });
    const res = await httpRequest(`${this.opts.baseUrl}/v1/listen?${params.toString()}`, {
      method: 'POST',
      provider: 'deepgram',
      headers: {
        authorization: `Token ${this.opts.apiKey}`,
        'content-type': 'audio/mulaw',
      },
      body: audio,
      timeoutMs: this.opts.timeoutMs,
      fetchImpl: this.opts.fetchImpl,
    });
    const parsed = JSON.parse(res.text) as DeepgramResponse;
    const alt = parsed.results?.channels?.[0]?.alternatives?.[0];
    return { transcript: (alt?.transcript ?? '').trim(), confidence: alt?.confidence ?? null };
  }

  async health(): Promise<HealthStatus> {
    try {
      await httpRequest(`${this.opts.baseUrl}/v1/projects`, {
        provider: 'deepgram',
        headers: { authorization: `Token ${this.opts.apiKey}` },
        timeoutMs: this.opts.timeoutMs,
        fetchImpl: this.opts.fetchImpl,
      });
      return { provider: this.name, healthy: true };
    } catch (err) {
      return { provider: this.name, healthy: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }
}
