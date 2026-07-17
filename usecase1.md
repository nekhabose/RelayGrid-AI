# Use Case 1 — Carrier Availability Call

> **Status:** 🟢 Fully executed — every phase implemented and validated, including the SMS/email follow-up, opt-out consent signal, and the production step-0 screen. Full software pipeline green (60 new tests; whole workspace typechecks + lints). Live telephony is wired; only a real test call is pending vendor credentials (Twilio number + Deepgram + ElevenLabs). · **Owner:** Voice / Load-Coverage · **Spec refs:** §15.6, §26.3, §26.7, §27.3 · **Last updated:** 2026-07-17

The AI places the **first outbound voice call** in the load-coverage workflow: it
dials a matched carrier and asks whether they have a truck available for a
specific load. The call collects a fixed set of facts, and — critically — only a
**schema-validated** structured result is allowed to flow downstream. The voice
agent's free-form speech is never trusted for a transactional fact.

> _"Hi, this is RelayGrid calling about a dry van load from Dallas to Phoenix. Do
> you have a truck available for pickup tomorrow?"_

---

## 1. The outcome contract

Every availability call reduces to this validated object (the negotiation call —
use case 2 — is a *separate*, later call with its own rate-focused schema):

```jsonc
{
  "outcome": "interested",              // interested | not_interested | no_truck | callback_requested |
                                        // wrong_dispatcher | no_answer | voicemail | wrong_number | opt_out
  "truckAvailable": true,               // bool | null   (null until confirmed/denied)
  "equipmentType": "dry_van",           // string | null
  "pickupAvailability": "2026-07-20T08:00:00-05:00", // ISO 8601 | null (null unless a concrete time was stated)
  "deliveryConstraints": "must deliver by Wed 5pm", // free text
  "isCorrectDispatcher": true,          // bool | null  — did we reach the right person
  "followUpChannel": "sms",             // sms | email | none — how the carrier wants details
  "followUpContact": "+1...",           // string | null
  "confidence": 0.9,                    // 0..1 — low confidence forces human review
  "notes": ""                           // operator-only free text, never a transactional fact
}
```

**The guardrail (§26.7 — "the agent may not invent facts").** `pickupAvailability`
stays `null` unless the carrier stated a concrete date/time; `truckAvailable`
stays `null` unless clearly confirmed or denied. A reducer collapses the
extraction into the single downstream signal — *is this carrier a live coverage
candidate?* — and any failed/low-confidence extraction is treated as "no signal",
never as a fabricated yes.

---

## 2. Where it sits in the workflow

```
                 ┌─────────────────── THIS USE CASE ───────────────────┐
 match carriers  │  availability call → structured outcome → persist   │  negotiate rate → reserve → book
 (deterministic) │  (voice-service + ai-gateway extraction)            │  (use case 2, existing)
                 └─────────────────────────────────────────────────────┘
```

It is **step 0** of `CoverLoadOrchestrator`: a `not_interested` / `no_truck` /
`no_answer` outcome removes the carrier from the wave *before* any rate
negotiation is attempted, so autonomous negotiation only ever runs against
carriers who confirmed live capacity.

---

## 3. Target architecture

```
[Broker console]                                        apps/web/components/AvailabilityCall.tsx
   │ POST /api/rg/v1/voice/availability-call            → BFF proxy → apps/api
   ▼
[apps/api  voice/ module]  ── resolves carrier contact + load, mints correlationId ──▶
   │  application.telephony.placeCall()  (TwilioTelephonyProvider — existing)
   ▼
Twilio ──(Media Streams, μ-law 8k over WebSocket)──▶ [apps/voice-service]   ← dependency-free WS server
                                                        ├─ Deepgram STT adapter      (packages/providers)
                                                        ├─ AvailabilityCallDialogue  (packages/app-core) — the script FSM
                                                        │     turn phrasing via @relaygrid/ai-gateway.complete()
                                                        ├─ ElevenLabs TTS adapter     (packages/providers)
                                                        └─ on hangup:
                                                             AvailabilityCallAnalyst.analyze(transcript)
                                                             → gateway.structured(AvailabilityCallExtractionSchema)
                                                             → POST /v1/voice/webhook
   ▼
[apps/api  voice/ module]  ── persist CarrierCall (carrier_calls table) ──▶ update truck_availability ──▶ emit events
   ▼
(feeds CoverLoadOrchestrator step 0)
```

**Layering discipline (unchanged from the rest of the repo):** the model is
confined to two roles — *advisory phrasing* and *schema-validated extraction*. It
never decides eligibility, availability truth, or whether to negotiate. "AI
proposes, domain executes."

---

## 4. The phases

Each phase is independently compiled and unit-tested (`npx vitest run <file>`)
before the next begins. Nothing depends on a new third-party install — vendor
adapters are dependency-free HTTP/protocol, exactly like the existing
`packages/providers/src/twilio.ts`.

### Phase 1 — Availability-call domain contract
**Goal.** Encode the outcome contract and the persisted call aggregate as pure,
tested domain code.
**Design.**
- `packages/domain/src/availability-call.ts` — `AVAILABILITY_OUTCOMES`,
  `AvailabilityCallExtractionSchema` (zod), `AVAILABILITY_CALL_PROMPT_ID`, and the
  `reduceToCoverageSignal()` guardrail (parallels `voice.ts`).
- `packages/domain/src/carrier-call.ts` — the `CarrierCall` persisted aggregate
  (`TenantOwned & Versioned`), its lifecycle state machine, `createCarrierCall()`
  (initiate) and `recordCallOutcome()` (settle), parallel to `availability.ts`.
- Exported from `packages/domain/src/index.ts`.
**Validation.** `availability-call.test.ts` + `carrier-call.test.ts`: schema
boundary rejects, the null-unless-stated guardrail, and the lifecycle transitions.

### Phase 2 — Register the availability-call prompt
**Goal.** Make the extraction prompt a first-class, versioned gateway prompt so
`gateway.structured()`'s §37.4 registration check passes.
**Design.** Add `voice.call.availability` to `DEFAULT_PROMPTS` in
`packages/ai-gateway/src/factory.ts`.
**Validation.** A gateway test drives `structured()` with the mock provider and
asserts a valid extraction round-trips and an unregistered prompt throws.

### Phase 3 — Voice-service (dialogue + adapters + runtime)
**Goal.** The live conversation runtime, built from tested pure logic plus
dependency-free vendor adapters.
**Design.**
- `packages/app-core/src/availability-call-dialogue.ts` — the deterministic
  script FSM: `greet → confirm_dispatcher → ask_interest → ask_truck_equipment →
  ask_pickup → ask_delivery → ask_followup → close`. Each turn has a deterministic
  fallback line and an optional model-phrased line via the gateway, so the state
  machine is fully testable with no model.
- `packages/app-core/src/availability-call-analyst.ts` —
  `AvailabilityCallAnalyst.analyze(transcript)`: forces the transcript through
  `gateway.structured(AvailabilityCallExtractionSchema)`; a gateway failure yields
  a safe `no_answer`/low-confidence result, never an invented fact (parallels
  `GatewayVoiceResponder` in `ai-seams.ts`).
- `packages/app-core/src/availability-call-session.ts` — orchestrates one call:
  drives the dialogue over transcript turns, accumulates the transcript, and runs
  the analyst on hangup.
- `packages/providers/src/deepgram.ts` (STT), `elevenlabs.ts` (TTS),
  `twilio-media.ts` (Media Streams frame parse / μ-law helpers) — dependency-free,
  behind `SpeechToText` / `TextToSpeech` ports.
- `apps/voice-service/` — a dependency-free RFC6455 WebSocket server
  (`node:http` + `node:crypto`) that speaks the Twilio Media Streams JSON
  protocol and wires the session.
**Validation.** Dialogue FSM tests (all slots collected, early-exit on
not-interested); analyst tests against the mock gateway; frame-parser tests;
session tests driven by a fixture transcript (the "simulate first" harness).

### Phase 4 — API webhook + persistence
**Goal.** Initiate calls and durably record outcomes.
**Design.**
- `AvailabilityCallService` (`packages/app-core`) — `initiate()` (resolve
  carrier+load, place the call, persist an `initiated` `CarrierCall`), `settle()`
  (validate the webhook extraction, persist the outcome, **dispatch the SMS/email
  follow-up**, **emit the `message.opted_out` consent signal on opt-out**, emit
  events), `context()`/`history()` reads, and `screenFor()` (the production step-0
  gate reading persisted call outcomes). Registered on `Application` with a
  `carrierCalls` repository (defaults to `InMemoryStore`).
- `apps/api/src/voice/voice.controller.ts` — `POST /v1/voice/availability-call`
  (initiate) and `POST /v1/voice/webhook` (settle); wired into `AppModule`.
- `packages/db` — `carrier_calls` Drizzle table + migration `0007_carrier_calls.sql`.
- New RBAC permission `voice:manage`; new event types `carrier_call.*`.
**Validation.** Service tests (initiate persists + places call via a fake
telephony port; settle validates + updates availability); controller body-parse
tests.

### Phase 5 — Web trigger + result panel
**Goal.** A broker can launch the call and read the structured outcome from the
console.
**Design.** `apps/web/components/AvailabilityCall.tsx` — a "Call carrier for
availability" action (through the existing `/api/rg` BFF proxy) plus an outcome
card rendering the validated fields. Surfaced on the load-coverage page beside
`CoverLoad.tsx`.
**Validation.** Component reducer/formatter unit tests; typecheck.

### Phase 6 — Simulate end-to-end, then go-live wiring
**Goal.** Prove the whole pipeline without telephony, then document the live
switch.
**Design.** An end-to-end test drives a fixture transcript through
session → analyst → service → persistence → coverage signal. Wire the outcome as
`CoverLoadOrchestrator` step 0 behind a flag — the orchestrator takes an optional
`availabilityScreen`, and `AvailabilityCallService.screenFor()` supplies it from
persisted call outcomes. Document the go-live checklist
(env, Twilio number, Deepgram/ElevenLabs keys, webhook URL, a real test call).
**Validation.** The end-to-end test is green; go-live checklist below.

---

## 5. Security & PII

- Call transcripts may contain PII; they pass through the gateway's existing
  `redact()` before any model call and are stored minimally.
- The webhook is authenticated and RBAC-gated (`voice:manage`); the extraction is
  re-validated server-side against the schema — the voice-service is treated as
  untrusted input, not a trust boundary.
- `opt_out` is terminal and **acted on**: `settle` emits the canonical
  `message.opted_out` consent signal (the same one the messaging system honors,
  §17) and never dispatches a follow-up.
- **Follow-up is delivered, not just captured**: when the carrier is engaged and
  asked for SMS/email, `settle` sends the load details on that channel (to the
  number/email they stated, else the carrier's dispatch contact), best-effort so
  a provider outage never fails the webhook.

---

## 6. Go-live checklist

Code-complete; each item below is a production wiring step that needs live
credentials / a phone, not more code:

- [ ] `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `MESSAGING_FROM` set (API auto-wires telephony — `provider-config.ts`).
- [ ] `TWILIO_VOICE_URL` points at the deployed `voice-service` `/voice/twiml`.
- [ ] `DEEPGRAM_API_KEY`, `ELEVENLABS_API_KEY` (+ voice id) set (`.env.example` documents all voice vars).
- [ ] `AI_DEFAULT_PROVIDER` set to a real provider for extraction quality.
- [ ] A real test call to a known number returns a validated outcome.
- [ ] Pass `availabilityScreen` into `CoverLoadOrchestrator.cover(...)` for the target tenant (step-0 gate is implemented and tested).

---

## 7. Status & validation log

Every phase was implemented, then validated with `npx vitest run <file>` and
`turbo run typecheck`; the whole workspace is green (**549 tests pass, 22
typecheck tasks pass, `eslint .` clean**). 60 tests are new to this use case.

| Phase | Status | Tests | Key files |
|------|--------|-------|-----------|
| 1 — Domain contract | ✅ | 13 | `packages/domain/src/availability-call.ts`, `carrier-call.ts` (+ `.test.ts`) |
| 2 — Prompt registration | ✅ | 3 | `packages/ai-gateway/src/factory.ts` (`DEFAULT_PROMPTS`), `availability-prompt.test.ts` |
| 3 — Voice-service | ✅ | 29 | `packages/app-core/src/availability-call-{dialogue,analyst,session}.ts`; `packages/providers/src/{deepgram,elevenlabs,twilio-media}.ts`; `apps/voice-service/src/*` |
| 4 — API + persistence + follow-up/opt-out | ✅ | 8 | `packages/app-core/src/availability-call-service.ts` (initiate/settle/context/history/screenFor + SMS/email follow-up + opt-out); `apps/api/src/voice/voice.controller.ts`; `packages/db` (`carrier_calls` table + `0007` migration) |
| 5 — Web UI | ✅ | 4 | `apps/web/components/AvailabilityCall.tsx`, `apps/web/lib/voice.ts`, broker load page |
| 6 — E2E + step-0 gate | ✅ | 3 | `packages/app-core/src/availability-call-e2e.test.ts`; `cover-load-orchestrator.ts` (`availabilityScreen`) + `screenFor` factory |

### Properties delivered

- **No invented facts (§26.7):** nullable slots stay null unless the carrier
  stated the fact; `reduceToCoverageSignal` only marks a carrier viable on
  `interested` **and** a confirmed truck; a failed/invalid extraction degrades to
  a safe `no_answer`, never a fabricated yes.
- **Schema at the boundary:** the model is forced through
  `AvailabilityCallExtractionSchema`; the API webhook re-validates the extraction
  as untrusted input.
- **Deterministic dialogue:** the script is a finite-state machine grounded only
  in load facts; model phrasing is optional and failure-tolerant.
- **Tenant-isolated + versioned + audited:** `CarrierCall` is a `TenantOwned &
  Versioned` aggregate; every initiate/settle writes an audit record and a
  `carrier_call.*` event.
- **Dependency-free vendor adapters:** Deepgram/ElevenLabs/Twilio-media and the
  RFC 6455 server use no SDKs, matching the repo's existing adapter philosophy.
- **Additive step-0 gate:** `availabilityScreen` filters non-viable carriers
  before negotiation with zero change to existing cover-load behaviour;
  `screenFor` builds it from persisted call outcomes for production use.
- **Closed the loop on captured fields:** the requested SMS/email follow-up is
  actually delivered, and an `opt_out` emits the `message.opted_out` consent
  signal — the captured preferences drive real actions, not just storage.
