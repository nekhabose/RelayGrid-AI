/**
 * Twilio Media Streams protocol helpers (spec §15). Twilio bridges a live phone
 * call to a WebSocket and exchanges newline-free JSON TEXT frames; there is no
 * vendor SDK involved, so — like `twilio.ts` — these are dependency-free pure
 * functions the voice-service and its tests share. Also included is the G.711
 * μ-law codec Twilio uses for its 8 kHz audio, so synthesized speech (PCM) can be
 * encoded for the outbound track and inbound audio decoded for STT if needed.
 */

export interface TwilioStartFrame {
  event: 'start';
  streamSid: string;
  callSid: string;
  /** Any <Parameter> values passed in the TwiML <Stream> (we pass call lineage). */
  customParameters: Record<string, string>;
}
export interface TwilioMediaFrame {
  event: 'media';
  streamSid: string;
  track: string;
  /** Base64 μ-law payload. */
  payload: string;
}
export interface TwilioStopFrame {
  event: 'stop';
  streamSid: string;
}
export interface TwilioMarkFrame {
  event: 'mark';
  streamSid: string;
  name: string;
}
export interface TwilioOtherFrame {
  event: 'connected' | 'dtmf' | 'unknown';
}
export type TwilioFrame =
  | TwilioStartFrame
  | TwilioMediaFrame
  | TwilioStopFrame
  | TwilioMarkFrame
  | TwilioOtherFrame;

/** Parse an inbound Twilio Media Streams JSON text frame into a typed union. */
export function parseTwilioFrame(text: string): TwilioFrame {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { event: 'unknown' };
  }
  switch (msg.event) {
    case 'start': {
      const start = (msg.start ?? {}) as Record<string, unknown>;
      return {
        event: 'start',
        streamSid: String(msg.streamSid ?? start.streamSid ?? ''),
        callSid: String(start.callSid ?? ''),
        customParameters: (start.customParameters as Record<string, string>) ?? {},
      };
    }
    case 'media': {
      const media = (msg.media ?? {}) as Record<string, unknown>;
      return {
        event: 'media',
        streamSid: String(msg.streamSid ?? ''),
        track: String(media.track ?? 'inbound'),
        payload: String(media.payload ?? ''),
      };
    }
    case 'stop':
      return { event: 'stop', streamSid: String(msg.streamSid ?? '') };
    case 'mark': {
      const mark = (msg.mark ?? {}) as Record<string, unknown>;
      return { event: 'mark', streamSid: String(msg.streamSid ?? ''), name: String(mark.name ?? '') };
    }
    case 'connected':
      return { event: 'connected' };
    case 'dtmf':
      return { event: 'dtmf' };
    default:
      return { event: 'unknown' };
  }
}

/** Build an outbound media frame that streams μ-law audio back to the caller. */
export function buildMediaFrame(streamSid: string, payloadBase64: string): string {
  return JSON.stringify({ event: 'media', streamSid, media: { payload: payloadBase64 } });
}

/** Build a mark frame — Twilio echoes it back once the queued audio has played. */
export function buildMarkFrame(streamSid: string, name: string): string {
  return JSON.stringify({ event: 'mark', streamSid, mark: { name } });
}

/** Build a clear frame — flushes buffered outbound audio (barge-in). */
export function buildClearFrame(streamSid: string): string {
  return JSON.stringify({ event: 'clear', streamSid });
}

// ---------------------------------------------------------------------------
// G.711 μ-law codec (ITU-T). Twilio's `audio/x-mulaw` @ 8 kHz.
// ---------------------------------------------------------------------------

const MULAW_BIAS = 0x84;
const MULAW_CLIP = 32635;

/** Encode one 16-bit PCM sample to a μ-law byte. */
export function muLawEncodeSample(sample: number): number {
  let s = Math.max(-32768, Math.min(32767, sample | 0));
  const sign = s < 0 ? 0x80 : 0x00;
  if (s < 0) s = -s;
  if (s > MULAW_CLIP) s = MULAW_CLIP;
  s += MULAW_BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return (~(sign | (exponent << 4) | mantissa)) & 0xff;
}

/** Decode one μ-law byte back to a 16-bit PCM sample. */
export function muLawDecodeSample(muLaw: number): number {
  const u = ~muLaw & 0xff;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let sample = ((mantissa << 3) + MULAW_BIAS) << exponent;
  sample -= MULAW_BIAS;
  return (u & 0x80) !== 0 ? -sample : sample;
}

/** Encode a little-endian 16-bit PCM buffer to μ-law bytes. */
export function pcm16ToMuLaw(pcm: Buffer): Buffer {
  const out = Buffer.allocUnsafe(pcm.length >> 1);
  for (let i = 0, j = 0; i + 1 < pcm.length; i += 2, j++) {
    out[j] = muLawEncodeSample(pcm.readInt16LE(i));
  }
  return out;
}

/** Decode μ-law bytes to a little-endian 16-bit PCM buffer. */
export function muLawToPcm16(mulaw: Buffer): Buffer {
  const out = Buffer.allocUnsafe(mulaw.length * 2);
  for (let i = 0; i < mulaw.length; i++) {
    out.writeInt16LE(muLawDecodeSample(mulaw[i]!), i * 2);
  }
  return out;
}
