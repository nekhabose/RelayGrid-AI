import { createServer as createHttp, type Server as HttpServer, type IncomingMessage } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { DeepgramSpeechToText } from './deepgram';
import { ElevenLabsTextToSpeech } from './elevenlabs';
import {
  buildClearFrame,
  buildMarkFrame,
  buildMediaFrame,
  muLawDecodeSample,
  muLawEncodeSample,
  muLawToPcm16,
  parseTwilioFrame,
  pcm16ToMuLaw,
} from './twilio-media';

const servers: Array<{ close: () => void }> = [];
afterEach(() => {
  while (servers.length) servers.pop()!.close();
});

interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: Buffer;
}

async function http(
  handler: (rec: Recorded) => { status: number; headers?: Record<string, string>; body: string | Buffer },
): Promise<{ url: string; calls: Recorded[] }> {
  const calls: Recorded[] = [];
  const server: HttpServer = createHttp((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      calls.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks),
      });
      const { status, headers, body } = handler(calls[calls.length - 1]!);
      res.writeHead(status, headers);
      res.end(body);
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as { port: number }).port;
  servers.push({ close: () => server.close() });
  return { url: `http://127.0.0.1:${port}`, calls };
}

describe('DeepgramSpeechToText', () => {
  it('POSTs μ-law audio with token auth and reads the top alternative', async () => {
    const fake = await http(() => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        results: { channels: [{ alternatives: [{ transcript: 'yes we have a van', confidence: 0.97 }] }] },
      }),
    }));
    const stt = new DeepgramSpeechToText({ apiKey: 'dg_key', baseUrl: fake.url });
    const result = await stt.transcribe(Buffer.from([0xff, 0x7f, 0x00]));
    expect(result.transcript).toBe('yes we have a van');
    expect(result.confidence).toBe(0.97);
    const call = fake.calls[0]!;
    expect(call.url).toContain('/v1/listen');
    expect(call.url).toContain('encoding=mulaw');
    expect(call.headers['authorization']).toBe('Token dg_key');
  });
});

describe('ElevenLabsTextToSpeech', () => {
  it('POSTs the line and returns audio bytes for the requested format', async () => {
    const audio = Buffer.from([0x01, 0x02, 0x03, 0x04]);
    const fake = await http(() => ({ status: 200, headers: { 'content-type': 'audio/basic' }, body: audio }));
    const tts = new ElevenLabsTextToSpeech({ apiKey: 'xi_key', baseUrl: fake.url, voiceId: 'v1' });
    const speech = await tts.synthesize('Do you have a dry van available?');
    expect(Buffer.compare(speech.audio, audio)).toBe(0);
    expect(speech.contentType).toBe('audio/basic');
    const call = fake.calls[0]!;
    expect(call.url).toContain('/v1/text-to-speech/v1');
    expect(call.url).toContain('output_format=ulaw_8000');
    expect(call.headers['xi-api-key']).toBe('xi_key');
    expect(call.body.toString('utf8')).toContain('Do you have a dry van');
  });
});

describe('Twilio Media Streams frame codec', () => {
  it('parses start / media / mark / stop frames', () => {
    const start = parseTwilioFrame(
      JSON.stringify({
        event: 'start',
        streamSid: 'MZ1',
        start: { callSid: 'CA1', customParameters: { correlationId: 'corr-1' } },
      }),
    );
    expect(start).toEqual({ event: 'start', streamSid: 'MZ1', callSid: 'CA1', customParameters: { correlationId: 'corr-1' } });

    const media = parseTwilioFrame(JSON.stringify({ event: 'media', streamSid: 'MZ1', media: { track: 'inbound', payload: 'AAA=' } }));
    expect(media).toMatchObject({ event: 'media', payload: 'AAA=', track: 'inbound' });

    expect(parseTwilioFrame(JSON.stringify({ event: 'mark', streamSid: 'MZ1', mark: { name: 'line-3' } }))).toMatchObject({ event: 'mark', name: 'line-3' });
    expect(parseTwilioFrame(JSON.stringify({ event: 'stop', streamSid: 'MZ1' }))).toEqual({ event: 'stop', streamSid: 'MZ1' });
    expect(parseTwilioFrame('not json')).toEqual({ event: 'unknown' });
  });

  it('builds outbound media / mark / clear frames Twilio accepts', () => {
    expect(JSON.parse(buildMediaFrame('MZ1', 'QUJD'))).toEqual({ event: 'media', streamSid: 'MZ1', media: { payload: 'QUJD' } });
    expect(JSON.parse(buildMarkFrame('MZ1', 'done'))).toEqual({ event: 'mark', streamSid: 'MZ1', mark: { name: 'done' } });
    expect(JSON.parse(buildClearFrame('MZ1'))).toEqual({ event: 'clear', streamSid: 'MZ1' });
  });
});

describe('G.711 μ-law codec', () => {
  it('is self-consistent: encode(decode(b)) === b for every μ-law byte (bar signed-zero)', () => {
    for (let b = 0; b < 256; b++) {
      // 0x7F is negative-zero; like the ITU reference codec it collapses onto the
      // positive-zero code 0xFF, since both decode to PCM 0. Every other code is stable.
      const expected = b === 0x7f ? 0xff : b;
      expect(muLawEncodeSample(muLawDecodeSample(b))).toBe(expected);
    }
  });

  it('round-trips a PCM buffer through μ-law within the quantization error', () => {
    const pcm = Buffer.alloc(8);
    [0, 1000, -1000, 20000].forEach((v, i) => pcm.writeInt16LE(v, i * 2));
    const back = muLawToPcm16(pcm16ToMuLaw(pcm));
    for (let i = 0; i < 4; i++) {
      const original = pcm.readInt16LE(i * 2);
      const decoded = back.readInt16LE(i * 2);
      // μ-law is lossy; the error is bounded and grows with amplitude.
      expect(Math.abs(decoded - original)).toBeLessThanOrEqual(Math.max(256, Math.abs(original) * 0.1));
    }
  });
});
