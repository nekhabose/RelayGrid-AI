import { httpBytes } from './http';
import type { HealthStatus, Speech, TextToSpeech } from './types';

/**
 * ElevenLabs text-to-speech adapter (spec §15 voice pipeline). Dependency-free:
 * it POSTs the agent line to the ElevenLabs TTS endpoint and returns the audio
 * bytes. Request `ulaw_8000` output so the audio can be base64-framed straight
 * back over the Twilio media socket with no transcoding. Inject `fetchImpl` to
 * exercise it against a fake server; wrap in the platform `CircuitBreaker` at the
 * composition root.
 */
export interface ElevenLabsOptions {
  apiKey: string;
  /** Default voice used when a call does not specify one. */
  voiceId?: string;
  modelId?: string;
  /** Defaults to ElevenLabs; a fake server URL in tests. */
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const FORMAT_CONTENT_TYPE: Record<string, string> = {
  ulaw_8000: 'audio/basic',
  mp3_44100_128: 'audio/mpeg',
  pcm_16000: 'audio/l16',
};

export class ElevenLabsTextToSpeech implements TextToSpeech {
  readonly name = 'elevenlabs-tts';
  private readonly opts: Required<Omit<ElevenLabsOptions, 'fetchImpl'>> & { fetchImpl?: typeof fetch };

  constructor(options: ElevenLabsOptions) {
    this.opts = {
      apiKey: options.apiKey,
      voiceId: options.voiceId ?? 'Rachel',
      modelId: options.modelId ?? 'eleven_turbo_v2',
      baseUrl: options.baseUrl ?? 'https://api.elevenlabs.io',
      timeoutMs: options.timeoutMs ?? 15_000,
      fetchImpl: options.fetchImpl,
    };
  }

  async synthesize(
    text: string,
    opts: { voiceId?: string; format?: string } = {},
  ): Promise<Speech> {
    const voiceId = opts.voiceId ?? this.opts.voiceId;
    const format = opts.format ?? 'ulaw_8000';
    const res = await httpBytes(
      `${this.opts.baseUrl}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${format}`,
      {
        method: 'POST',
        provider: 'elevenlabs',
        headers: {
          'xi-api-key': this.opts.apiKey,
          'content-type': 'application/json',
          accept: 'audio/*',
        },
        body: JSON.stringify({ text, model_id: this.opts.modelId }),
        timeoutMs: this.opts.timeoutMs,
        fetchImpl: this.opts.fetchImpl,
      },
    );
    return { audio: res.bytes, contentType: FORMAT_CONTENT_TYPE[format] ?? 'application/octet-stream' };
  }

  async health(): Promise<HealthStatus> {
    try {
      await httpBytes(`${this.opts.baseUrl}/v1/voices`, {
        provider: 'elevenlabs',
        headers: { 'xi-api-key': this.opts.apiKey },
        timeoutMs: this.opts.timeoutMs,
        fetchImpl: this.opts.fetchImpl,
      });
      return { provider: this.name, healthy: true };
    } catch (err) {
      return { provider: this.name, healthy: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }
}
