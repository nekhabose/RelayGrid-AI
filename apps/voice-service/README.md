# @relaygrid/voice-service

The real-time voice runtime for **Use Case 1 — Carrier Availability Call** (see
`usecase1.md` at the repo root). It terminates a Twilio Media Stream and runs the
live conversation: **STT → dialogue → TTS**, then settles a schema-validated
outcome to the RelayGrid API.

Dependency-free by design — no vendor or WebSocket SDK — matching the rest of
`packages/providers`. The WebSocket server is a minimal RFC 6455 implementation
over `node:http` + `node:crypto`.

## Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| `GET`  | `/voice/twiml?correlationId=…` | TwiML that opens a Media Stream back to this service. `TWILIO_VOICE_URL` in the API points here. |
| `WS`   | `/media` (upgrade) | The Twilio Media Stream: μ-law 8 kHz audio in/out as JSON frames. |
| `GET`  | `/health` | Liveness. |

## Call flow

```
Twilio ──GET /voice/twiml──▶ <Connect><Stream> (correlationId forwarded)
Twilio ──WS /media──▶ start ─▶ fetch call context from API ─▶ LiveCallController.begin() (speaks greeting)
                      media ─▶ SilenceSegmenter ─▶ Deepgram STT ─▶ controller.onCallerUtterance()
                                                                       └▶ next agent line ─▶ ElevenLabs TTS ─▶ media frames out
                      stop  ─▶ controller.finish() ─▶ analyst extraction ─▶ POST /v1/voice/webhook
```

## Modules

- **Pure + unit-tested:** `twiml.ts`, `ws-frame.ts` (RFC 6455 codec + handshake),
  `live-call-controller.ts` (per-call state machine), `media-pump.ts` (utterance
  segmentation). Run `pnpm vitest run apps/voice-service`.
- **Live glue (needs credentials + a phone):** `server.ts` — the socket plumbing
  and vendor wiring. Exercised end to end only against real Twilio/Deepgram/
  ElevenLabs.

The dialogue FSM and extraction analyst it orchestrates live in
`@relaygrid/app-core`; the STT/TTS/Media-Stream adapters live in
`@relaygrid/providers`.

## Configuration (env)

| Var | Default | Notes |
|-----|---------|-------|
| `VOICE_SERVICE_PORT` | `8787` | HTTP + WS port |
| `VOICE_PUBLIC_STREAM_URL` | `wss://localhost:8787/media` | Public wss URL put into the TwiML |
| `VOICE_SILENCE_MS` | `800` | Utterance segmentation gap |
| `AI_DEFAULT_PROVIDER` | `mock` | Extraction model provider |
| `DEEPGRAM_API_KEY` | – | STT (disabled if unset) |
| `ELEVENLABS_API_KEY` / `ELEVENLABS_VOICE_ID` | – | TTS (disabled if unset) |
| `RELAYGRID_API_BASE_URL` | `http://localhost:3000` | Call-context + webhook target |
| `VOICE_SERVICE_API_TOKEN` | – | Bearer token for the API webhook |

## Local run

```bash
pnpm --filter @relaygrid/voice-service dev
```

With no vendor keys the service still boots and serves TwiML; STT/TTS are marked
disabled until keys are set. The full pipeline is provable without telephony via
the `AvailabilityCallSession` simulate-first harness (`packages/app-core`).
