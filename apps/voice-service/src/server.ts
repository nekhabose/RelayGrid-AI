import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { createLogger } from '@relaygrid/observability';
import { createModelGateway } from '@relaygrid/ai-gateway';
import {
  AvailabilityCallAnalyst,
  AvailabilityCallDialogue,
  type LoadContext,
} from '@relaygrid/app-core';
import {
  DeepgramSpeechToText,
  ElevenLabsTextToSpeech,
  buildMediaFrame,
  parseTwilioFrame,
  type SpeechToText,
  type TextToSpeech,
} from '@relaygrid/providers';
import { loadConfig, type VoiceServiceConfig } from './config';
import { availabilityCallTwiml } from './twiml';
import { acceptKey, decodeFrames, encodeTextFrame } from './ws-frame';
import { LiveCallController } from './live-call-controller';
import { SilenceSegmenter } from './media-pump';

/**
 * The voice-service runtime (spec §15). It does two things:
 *   1. serves the TwiML that tells Twilio to open a Media Stream back here;
 *   2. terminates that WebSocket, runs the live availability call
 *      (STT → dialogue → TTS), and settles the outcome to the API webhook.
 *
 * Everything below the pure modules (`twiml`, `ws-frame`, `live-call-controller`,
 * `media-pump`) is live glue: it needs Twilio + Deepgram + ElevenLabs
 * credentials and a real phone to exercise, which is why the logic it orchestrates
 * is unit-tested in isolation and this file is the thin integration seam.
 */

const config = loadConfig(process.env);
const logger = createLogger({ level: 'info', base: { service: 'voice-service' } });

const gateway = createModelGateway({
  defaultProvider: config.ai.provider,
  anthropicApiKey: config.ai.anthropicApiKey,
  openaiApiKey: config.ai.openaiApiKey,
  groqApiKey: config.ai.groqApiKey,
});

const stt: SpeechToText | null = config.deepgram.apiKey
  ? new DeepgramSpeechToText({ apiKey: config.deepgram.apiKey, model: config.deepgram.model })
  : null;
const tts: TextToSpeech | null = config.elevenlabs.apiKey
  ? new ElevenLabsTextToSpeech({ apiKey: config.elevenlabs.apiKey, voiceId: config.elevenlabs.voiceId })
  : null;

/** Context the API hands back for a placed call, keyed by correlation id. */
interface CallContext {
  carrierCallId: string;
  tenantId: string;
  load: LoadContext;
}

async function fetchCallContext(correlationId: string): Promise<CallContext | null> {
  try {
    const res = await fetch(`${config.apiBaseUrl}/v1/voice/context/${encodeURIComponent(correlationId)}`, {
      headers: config.apiToken ? { authorization: `Bearer ${config.apiToken}` } : {},
    });
    if (!res.ok) return null;
    return (await res.json()) as CallContext;
  } catch (err) {
    logger.warn('failed to fetch call context', { correlationId, error: String(err) });
    return null;
  }
}

async function postOutcome(correlationId: string, extraction: unknown): Promise<void> {
  try {
    await fetch(`${config.apiBaseUrl}/v1/voice/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.apiToken ? { authorization: `Bearer ${config.apiToken}` } : {}),
      },
      body: JSON.stringify({ correlationId, extraction }),
    });
  } catch (err) {
    logger.error('failed to post call outcome', { correlationId, error: String(err) });
  }
}

// ---- HTTP: the TwiML endpoint Twilio fetches on connect ----
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url.pathname === '/voice/twiml') {
    const correlationId = url.searchParams.get('correlationId') ?? '';
    const twiml = availabilityCallTwiml({ streamUrl: config.publicStreamUrl, correlationId });
    res.writeHead(200, { 'content-type': 'text/xml' });
    res.end(twiml);
    return;
  }
  res.writeHead(404).end();
});

// ---- WebSocket: the Twilio Media Stream ----
server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
  const key = req.headers['sec-websocket-key'];
  if (typeof key !== 'string') {
    socket.destroy();
    return;
  }
  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey(key)}`,
      '\r\n',
    ].join('\r\n'),
  );
  handleMediaSocket(socket);
});

function handleMediaSocket(socket: Duplex): void {
  let buffer: Buffer = Buffer.alloc(0);
  let streamSid = '';
  let controller: LiveCallController | null = null;
  let correlationId = '';
  const segmenter = new SilenceSegmenter((audio) => {
    void (async () => {
      if (!stt || !controller) return;
      const { transcript } = await stt.transcribe(audio);
      if (transcript) await controller.onCallerUtterance(transcript);
    })();
  }, config.silenceMs);

  const send = (text: string): void => {
    socket.write(encodeTextFrame(text));
  };

  const sendAudio = (mulaw: Buffer): void => {
    // Twilio expects ~20ms (160-byte) μ-law frames; chunk to be safe.
    for (let i = 0; i < mulaw.length; i += 160) {
      const chunk = mulaw.subarray(i, i + 160);
      send(buildMediaFrame(streamSid, chunk.toString('base64')));
    }
  };

  const synthesize = async (line: string): Promise<Buffer> => {
    if (!tts) return Buffer.alloc(0);
    const { audio } = await tts.synthesize(line, { format: 'ulaw_8000' });
    return audio;
  };

  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    const { messages, closed, rest } = decodeFrames(buffer);
    buffer = rest;
    for (const msg of messages) void onTwilioMessage(msg);
    if (closed) void onStop();
  });
  socket.on('close', () => void onStop());
  socket.on('error', () => void onStop());

  async function onTwilioMessage(text: string): Promise<void> {
    const frame = parseTwilioFrame(text);
    switch (frame.event) {
      case 'start': {
        streamSid = frame.streamSid;
        correlationId = frame.customParameters.correlationId ?? '';
        const ctx = await fetchCallContext(correlationId);
        if (!ctx) {
          logger.warn('no call context; closing media stream', { correlationId });
          onStop();
          return;
        }
        const analyst = new AvailabilityCallAnalyst(gateway, ctx.tenantId, logger);
        const dialogue = new AvailabilityCallDialogue(ctx.load);
        controller = new LiveCallController(dialogue, analyst, { synthesize, sendAudio });
        await controller.begin();
        return;
      }
      case 'media':
        if (frame.track === 'inbound') segmenter.push(frame.payload);
        return;
      case 'stop':
        await onStop();
        return;
      default:
        return;
    }
  }

  let stopped = false;
  async function onStop(): Promise<void> {
    if (stopped) return;
    stopped = true;
    segmenter.flush();
    segmenter.dispose();
    if (controller && !controller.isSettled) {
      const { extraction } = await controller.finish();
      await postOutcome(correlationId, extraction);
    }
    socket.end();
  }
}

if (require.main === module) {
  server.listen(config.port, () => {
    logger.info('voice-service listening', { port: config.port });
    logSetup(config);
  });
}

function logSetup(cfg: VoiceServiceConfig): void {
  logger.info('voice pipeline', {
    ai: cfg.ai.provider,
    stt: stt ? 'deepgram' : 'disabled (set DEEPGRAM_API_KEY)',
    tts: tts ? 'elevenlabs' : 'disabled (set ELEVENLABS_API_KEY)',
  });
}

export { server };
