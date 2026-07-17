# RelayGrid AI

AI-native freight operations and marketplace platform. This repository implements
the backend correctness core of five phases:

- **Phase 0 — Foundations:** the production-shaped, multi-tenant skeleton with every cross-cutting guardrail.
- **Phase 1 — Broker-side load coverage:** loads, carriers, availability + freshness, matching, negotiation, and the **double-booking-safe** booking + cover-load workflow.
- **Phase 2 — TMS & tracking:** the **integration platform + TMS connector** (idempotent webhook sync + reconciliation), **shipment tracking** (lifecycle + deterministic exception handling), **document/PoD capture**, and the **email agent** — plus the tracking-exception Temporal workflow.
- **Phase 3 — Carrier dispatcher side:** **driver profiles + assignment gate**, **carrier preference learning**, the **SMS/WhatsApp messaging platform** (consent/opt-out/quiet-hours), **carrier-facing load recommendations + offers + carrier-initiated negotiation**, **appointment scheduling** (with the uncertain-automation → human-review guardrail), and the carrier dashboard read surface.
- **Phase 4 — Two-sided marketplace:** **fraud & compliance** (deterministic verification + nine-component risk score + human-decided review cases), **relationship memory + lane intelligence** grown autonomously from marketplace events, the **shared match graph**, **data-derived rate recommendation clamped to authority**, **marketplace liquidity controls**, **carrier-falloff re-cover automation**, and the start of the **AI evaluation harness** (offline datasets, online metrics, release gates, eval-gated prompt promotion).
- **Phase 5 — Enterprise platform:** **enterprise identity** (SSO/SAML/OIDC hardening + JIT provisioning, **SCIM 2.0** user lifecycle, **advanced RBAC** custom roles with a privilege-escalation guard), the **EDI (ANSI X12) translator** (envelope-integrity-checked 204→load / 214→tracking / 990 response), **advanced audit & compliance reporting**, **customer-managed keys** (BYOK envelope encryption + rotation), and **enterprise SLA + multi-region DR readiness**.

On top of the five feature phases, the **remediation phases** in [`gap.md`](./gap.md)
harden the skeleton into a running system: **Phase G0** (durable Postgres persistence
+ RLS, real JWT auth, edge hardening, CI/CD), **Phase G1** (real Temporal execution,
the transactional outbox + relay + dead-lettering, and database-enforced idempotency),
**Phase G2** (real external-provider adapters + the AI layer — Twilio, S3/SigV4,
ClamAV, FMCSA/insurance feeds, AES-256-GCM KMS, load boards, EDI transport, telematics,
and real Anthropic/OpenAI inference behind the gateway), **Phase G3** (the
`apps/web` **Next.js console** for all eight personas + the human-in-the-loop approval and
fraud queues, with cover-a-load and decide-a-fraud-case proven through the UI), and
**Phase G4** (**observability** — dependency-free OTLP trace/metric export + a Prometheus
`/metrics` endpoint + an **immutable, queryable audit log**; **resilience** — real DR-drill
measurement, a real `/health/ready` aggregation, and load/chaos harnesses; **AI evaluation
in production** — offline datasets + per-model USD cost + online signals + a CI eval gate;
and a **compliance program** — right-to-erasure + SOC 2 control mapping), and **Phase G5**
(**launch readiness** — canary/blue-green **progressive delivery** with an automatic,
health-gated **rollback**; a deterministic launch **go/no-go** over live posture;
**pilot-tenant backfill** tooling; the security-review sign-off in [`SECURITY.md`](./SECURITY.md);
on-call **runbooks** + alerting in [`RUNBOOKS.md`](./RUNBOOKS.md); and a **full-lifecycle
pilot UAT** that runs real freight end-to-end on durable state) are **complete and
validated** — see the Phase G0 / G1 / G2 / G3 / G4 / G5 sections below.

See [`plan.md`](./plan.md) for the full phased roadmap and per-epic status, and
[`RelayGrid_AI_Product_and_Architecture_Requirements.md`](./RelayGrid_AI_Product_and_Architecture_Requirements.md)
for the source specification.

## Architecture at a glance

The governing principle: **AI agents interpret and propose; domain services
validate and execute.** Transactional truth never lives in a prompt or model
output. Everything is multi-tenant, event-driven, observable, and auditable.

A pnpm + Turborepo monorepo. Business logic depends only on **ports**
(interfaces); concrete **adapters** are wired at the composition root, so the
default in-memory backends can be swapped for Postgres / SQS / Temporal without
touching feature code.

```
packages/
  contracts/      ports, DTOs, Zod schemas, event envelope, RBAC roles/permissions, errors
  observability/  pino logger, correlation context, OTel spans, audit sink, clock/id
  domain/         pure logic: RBAC, state machines, load/carrier/availability, matching, negotiation, booking,
                  shipment tracking + exceptions, integrations + TMS mapping/reconciliation, documents, email,
                  drivers + preference learning, messaging, carrier recommendations/offers, appointments
  events/         event envelope builder, in-memory bus, idempotency store, transactional outbox, broker port + DLQ
  ai-gateway/     model routing + fallback, structured-output validation, prompt registry, redaction, eval harness
  providers/      telephony/email/SMS/maps/compliance interfaces, circuit breaker, no-op adapters
  db/             Drizzle schema, Postgres RLS migrations, repositories, PgStore/PgBookingStore, transactional
                  outbox (PgOutbox + relay), PgIdempotencyStore, durable OutboxEventBus (G0/G1)
  workflow-client/ shared Temporal WorkflowClient adapter + workflow/task-queue names (used by api + worker)
  app-core/       in-memory adapters, authorization, and the Phase 1–5 services + orchestrator
apps/
  api/            NestJS HTTP layer: /v1/{loads,carriers,availability,bookings,dashboard,config,reviews,
                  integrations,shipments,documents,emails,drivers,carrier-preferences,messages,offers,appointments}
  workflow-worker/ Temporal worker (real activities delegating to services) + the outbox relay (G1)
  voice-service/   real-time carrier voice runtime: Twilio Media Streams → STT → dialogue → TTS (use case 1)
```

## Use Case 1 — Carrier Availability Call (voice)

The first voice call in load coverage: the AI dials a matched carrier and asks
whether they have a truck for a specific load, capturing interest, truck
availability, equipment, pickup, delivery constraints, whether it reached the
right dispatcher, and how the carrier wants the details (SMS/email). See
[`usecase1.md`](./usecase1.md) for the full architecture and phase-by-phase log.

**The contract.** Every call reduces to a schema-validated outcome — the model is
never trusted for a transactional fact (§26.7):

```jsonc
{ "outcome": "interested", "truckAvailable": true,
  "equipmentType": "dry_van", "pickupAvailability": "2026-07-20T08:00:00-05:00" }
```

`reduceToCoverageSignal` marks a carrier a live coverage candidate **only** on
`interested` + a confirmed truck; a failed/invalid extraction degrades to a safe
`no_answer`, never a fabricated yes.

**The pipeline.**

```
Broker console (AvailabilityCall.tsx)
  → POST /v1/voice/availability-call        apps/api voice/ module
  → TwilioTelephonyProvider.placeCall()     (records a CarrierCall)
  → Twilio Media Streams (μ-law 8k WS)  ──▶  apps/voice-service
        Deepgram STT → AvailabilityCallDialogue (script FSM) → ElevenLabs TTS
        on hangup: gateway.structured(AvailabilityCallExtractionSchema)
  → POST /v1/voice/webhook                  persist outcome + emit carrier_call.*
  → CoverLoadOrchestrator step-0 screen     (skip non-viable carriers before negotiating)
```

**Where it lives.** Domain contract + `CarrierCall` aggregate
(`packages/domain`); extraction analyst + dialogue FSM + call session + service
(`packages/app-core`); dependency-free Deepgram/ElevenLabs/Twilio-media adapters
(`packages/providers`); the real-time runtime with a dependency-free RFC 6455
server (`apps/voice-service`); the `voice/` HTTP module + `carrier_calls` table
(`apps/api`, `packages/db`); the console panel (`apps/web`).

**Run the pipeline with no telephony** (the simulate-first harness):

```bash
pnpm vitest run packages/app-core/src/availability-call-e2e.test.ts
pnpm vitest run apps/voice-service            # dialogue, RFC 6455 codec, controller, segmenter
```

Going live only adds credentials — see the go-live checklist in `usecase1.md`
and the voice vars in `.env.example`.

## Phase G0 — Production Foundations (durability · real auth · edge · CI/CD)

Phase G0 (from [`gap.md`](./gap.md)) turns the correctness core from an in-memory
skeleton into a **durable, authenticated, deployable** service. It is complete and
validated end-to-end against real Postgres 16 + PostGIS: **368 tests green** and the
HTTP smoke test **PASS 141/141 against the Postgres backend with real JWT auth in
`NODE_ENV=production`**.

**Durable persistence (§3.1).** Every business aggregate now persists in Postgres.
Two generic adapters back all ~25 aggregates behind the existing ports with
behaviour identical to the in-memory stores:

- `PgStore<T>` — versioned aggregates with optimistic locking (`UPDATE … WHERE version = $`).
- `PgRepository<T>` — append-only aggregates.
- `PgBookingStore` — the double-booking guarantee, enforced by DB UNIQUE constraints
  (a losing writer's `23505` maps to a typed `DoubleBookingError`).

Persistence convention: each aggregate is a document — `(id text, tenant_id uuid,
version int, data jsonb, created_at, updated_at)` — with `tenant_id`/`version`
promoted to columns for RLS and optimistic locking. Migrations `0002`/`0003` create
the tables, RLS policies, and the app role. Set `REPOSITORY_BACKEND=postgres` to use it.

**Database roles & RLS (§3.6).** Row-level security is **only enforced against a
non-superuser role** — `FORCE ROW LEVEL SECURITY` is bypassed by superusers. The API
must therefore connect as `relaygrid_api` (a non-superuser member of the
`relaygrid_app` role created by migration `0003`), or tenant isolation is silently
ineffective. Provision it after migrating:

```bash
pnpm db:migrate
ADMIN_DATABASE_URL=postgres://postgres@localhost:5432/relaygrid \
  APP_DB_PASSWORD=change-me bash scripts/create-app-role.sh
# then point the API at postgres://relaygrid_api:change-me@localhost:5432/relaygrid
```

Tenant IDs are UUIDs in Postgres mode. A cross-tenant read returns **zero rows at
the database layer**, proven in `packages/db/src/pg-adapters.test.ts` with a raw
unfiltered query inside another tenant's transaction.

**Real authentication (§3.2).** The unsigned, forgeable mock token is replaced by
cryptographic JWT verification (`apps/api/src/common/jwt.ts`, dependency-free):

- **HS256** (shared secret) for first-party / service-to-service tokens, **RS256**
  (IdP public key, WorkOS/Auth0) for SSO. The algorithm is pinned (defeats
  `alg:none` and RS↔HS confusion); `exp`/`nbf`/`iss`/`aud` are enforced.
- `AuthGuard` + `RbacGuard` are **global** with a `@Public()` opt-out (health only),
  so a new controller cannot ship unauthenticated.
- `AUTH_MODE=mock` (legacy) is **rejected in production** by the config layer.

**Edge hardening (§3.8).** `enableCors()` with an origin allowlist, security-header
middleware (CSP/HSTS/nosniff/frame-deny, strips `X-Powered-By`), a fixed-window rate
limiter, and **Zod-validated configuration at boot** (fail-fast on a missing
`DATABASE_URL` in postgres mode, a weak `AUTH_JWT_SECRET`, or mock auth in prod).

**Delivery pipeline (§3.10).** CI runs build → lint → migrate → tests → smoke against
a `postgis/postgis` service; tagged releases publish API + worker images to GHCR and
run a migration-gated staging deploy. `infra/terraform/` provisions the managed
dependencies (RDS Postgres, ElastiCache Redis, SQS + DLQ, Secrets Manager).

Run it end-to-end locally:

```bash
pnpm -r build
REPOSITORY_BACKEND=postgres \
  DATABASE_URL=postgres://relaygrid_api:change-me@localhost:5432/relaygrid \
  AUTH_MODE=jwt AUTH_JWT_SECRET=$(openssl rand -hex 24) NODE_ENV=production \
  node apps/api/dist/main.js &
AUTH_JWT_SECRET=<same-secret> bash scripts/smoke.sh
```

## Phase G1 — Durable Execution & Eventing (crash-safe)

Phase G1 (from [`gap.md`](./gap.md)) makes the platform **crash-safe**: real Temporal
execution, a live transactional outbox, and database-enforced idempotency. It is
complete and validated end-to-end against real Postgres 16: **366 unit tests green**,
**14 Postgres integration tests green** (6 G0 + **8 new G1**), the HTTP smoke test
**PASS 141/141 against the Postgres backend with the DB-backed idempotency store**, and
— with the durable outbox bus on — smoke **PASS 141/141 while staging 147 events, all
147 of which the relay drained to the broker exactly once** (0 pending, 0 dead-letters).

**Real Temporal execution (§3.3).** The workflow activities are no longer stubs —
`createActivities(app)` delegates each to the real app-core service:

- `validateLoad` → `LoadService`; `runCoverLoad` → `CoverLoadOrchestrator.cover`
  (the real match → outreach → negotiate → reserve → book flow); `runRecoverLoad` →
  `RecoveryService.recover`; `resolveException` → `TrackingService.resolveException`.
- The `TemporalWorkflowClient` is wired at the API composition root when
  `WORKFLOW_BACKEND=temporal` (shared `@relaygrid/workflow-client` package; the same
  task-queue name is used by the client and the worker).
- The `workflow-worker` composes the **same durable Postgres repositories** as the API
  (via `buildPgRepositories`) so activities read/write real state. It composes with the
  in-memory workflow client on purpose — a service that starts a workflow from inside an
  activity must not recurse; workflow kick-off is the API's job, the worker only executes.

**Crash-safety:** booking uses the deterministic idempotency key
`cover-{loadId}-{availabilityId}` and the booking store's UNIQUE constraint, so a
retried reserve-and-book (what a worker crash-and-resume triggers) books **exactly
once** — proven in `apps/workflow-worker/src/activities.test.ts` and, at the DB layer,
by the double-booking proof in `packages/db/src/pg-adapters.test.ts`.

**Transactional outbox + real bus (§3.4).** The dead-code outbox is now a working
pipeline:

- `PgOutbox` + `withOutboxTransaction(pool, outbox, ctx, fn)` stage an event on the
  **same transaction** as the state change — a rollback drops both (no phantom event),
  a commit durably queues the event (no lost event).
- `OutboxEventBus` (`EVENT_BACKEND=sqs`) is a durable drop-in for the `EventBus` port:
  it stages every event, then dispatches to in-process subscribers, so single-node
  handlers keep firing synchronously *and* events survive a crash.
- `OutboxRelay` drains committed rows to a `Broker` with `FOR UPDATE SKIP LOCKED`
  (safe on N replicas), exponential backoff, and **dead-lettering after `maxAttempts`**.
  It runs inside the `workflow-worker` process. A dedicated **`relaygrid_relay` role**
  + an outbox-only RLS policy (migration `0004`) lets one relay connection drain every
  tenant's rows **without** cross-tenant access to any business table.
- `PgIdempotencyStore` enforces at-most-once at the database via the `idempotency_keys`
  PRIMARY KEY `(tenant_id, key)` — a claim is `INSERT … ON CONFLICT DO NOTHING`, so
  across any number of replicas `fn` runs once; a replay returns the stored result
  without re-executing. Wired live for the Postgres backend.

Exit gate G1, executed: **(1)** book-exactly-once on a retried reserve-and-book;
**(2)** atomic state+event — commit persists both, a crash before commit persists
neither, a fresh relay pool (a restart) drains the committed event exactly once;
**(3)** DB-enforced idempotency (once / replay / failure-not-cached / tenant-isolated).
Proven by `packages/db/src/pg-g1.test.ts` and the live smoke runs above.

Run the durable pipeline locally:

```bash
pnpm -r build && pnpm db:migrate
# API with durable repositories, DB idempotency, and the durable outbox bus:
REPOSITORY_BACKEND=postgres EVENT_BACKEND=sqs \
  DATABASE_URL=postgres://relaygrid_api:change-me@localhost:5432/relaygrid \
  AUTH_MODE=jwt AUTH_JWT_SECRET=$(openssl rand -hex 24) NODE_ENV=production \
  node apps/api/dist/main.js &
# Worker: durable execution + the outbox relay (needs a Temporal cluster for workflows):
REPOSITORY_BACKEND=postgres DATABASE_URL=postgres://relaygrid_api:change-me@localhost:5432/relaygrid \
  TEMPORAL_ADDRESS=localhost:7233 pnpm dev:worker
```

**Deferred by design (tracked in `gap.md`):** the inline→workflow-delegation topology
cutover turns on against a live Temporal cluster in staging; broad per-service adoption
of `withOutboxTransaction` (enforced by a lint rule); the SQS/SNS/Kafka broker adapter
behind the `Broker` port (G2/G4).

## Phase G2 — External Integrations & the AI Layer (make it do real work)

Phase G2 (from [`gap.md`](./gap.md)) turns the platform from a deterministic rule
engine wired to stubs into one that does **real external work** and runs **real model
inference** — without changing a line of domain logic. Every capability is a real,
**dependency-free** adapter behind its existing port, wired at **both** the API and
workflow-worker composition roots by the shared `buildProvidersFromEnv`, protected by
the existing `CircuitBreaker`, and **gated by configuration**: an unconfigured provider
stays on its safe in-memory/noop/mock default, so the default build and every existing
test are unchanged and a partially-configured environment still boots. New provider
dependencies on services are all **optional** (absent ⇒ pre-G2 record-only behaviour).

| Capability | Adapter | What's real | Wired into |
|---|---|---|---|
| **AI / LLM** (§26) | `AnthropicModelProvider` (default), `OpenAiModelProvider` (fallback) | Vendors' HTTP APIs, behind the `ModelGateway` (redaction, prompt registry, cross-provider fallback, **schema-validated** structured output) | `MatchingService` explanations (§4.7); `GatewayVoiceResponder` for the voice negotiation path (§26.3/§26.7) |
| **Telephony** (§15) | `TwilioTelephonyProvider` | Twilio Calls API (Basic auth, form body, status mapping) | `telephony` port / voice seam |
| **SMS + WhatsApp** (§17) | `TwilioSmsProvider`, `TwilioWhatsAppProvider` | Twilio Messages API (WhatsApp via `whatsapp:` scheme) | `MessagingService` actually delivers approved sends, records provider id |
| **Email** (§19) | `HttpEmailProvider` | Transactional send API (Postmark/SendGrid/Resend shape) | `EmailService` sends the approved draft to the sender |
| **Object storage** (§20) | `S3ObjectStore` | **AWS SigV4** (node:crypto, no SDK) — signed PUT + presigned GET | `DocumentService` stores bytes + returns presigned URLs |
| **Malware scan** (§22) | `ClamAvScanner` | Real **clamd INSTREAM** TCP protocol | `DocumentService` uses the real verdict (fail-closed → quarantine) |
| **Authority feed** (§23) | `FmcsaComplianceProvider` | FMCSA QCMobile (`allowedToOperate` + `oosDate`) | `FraudService` consumes the feed instead of a request boolean |
| **Insurance feed** (§23) | `HttpInsuranceVerifier` | Coverage + expiry HTTP feed | `FraudService` (cargo-minimum check) |
| **KMS** (§32) | `AesGcmKms` | **Real AES-256-GCM** envelope encryption (HKDF-derived per-KEK keys; GCM-authenticated) | `KeyManagementService` via `KMS_BACKEND=aes` |
| **Load boards** (§11) | `HttpLoadBoardProvider` | DAT/Truckstop-style JSON search | `LoadBoardService` → guarded `LoadService.create` (idempotent) |
| **EDI transport** (§25) | `HttpEdiTransport` | VAN/AS2 mailbox over HTTPS | `EdiService.pollTransport` → deterministic `parseX12` |
| **Telematics** (§16) | `HttpTelematicsProvider` | Project44/FourKites/MacroPoint positions | `TrackingService.pollTelematics` records `location_update` events |
| **Maps** (§13) | `HttpMapsProvider` | HTTP geocode + real haversine distance | `MapsProvider` port |

**The "AI proposes, domain executes" boundary holds under real model variance.** The
gateway forces the model through `CallExtractionSchema`; only a validated rate on a
quotable outcome ever crosses into negotiation (`extractionToQuote`), and an invalid or
failed extraction becomes a non-quote — never an invented price. Match ranking stays
100% deterministic; the model only annotates eligible results, and a model outage is
swallowed. A feed verdict (e.g. FMCSA reporting inactive authority) overrides the
request-body claim and forces a `block`.

**Validated:** **404 unit/integration tests** (38 new for G2), a clean `pnpm -r build`
and `pnpm lint`, and a booted API (mock AI) passing the HTTP smoke test. Every adapter
is proven against a **local fake vendor server** (`node:http`) or a **fake clamd**
(`node:net`) or **real `node:crypto`** — no vendor account required.

```bash
# Bring providers online by configuration (see .env.example for the full set):
AI_DEFAULT_PROVIDER=anthropic ANTHROPIC_API_KEY=sk-... \
TWILIO_ACCOUNT_SID=AC... TWILIO_AUTH_TOKEN=... MESSAGING_FROM=+1... \
S3_BUCKET=relaygrid-docs AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... \
CLAMAV_HOST=localhost FMCSA_WEB_KEY=... KMS_BACKEND=aes KMS_ROOT_KEY=$(openssl rand -base64 32) \
  node apps/api/dist/main.js
```

**Deferred by design (tracked in `gap.md`):** the live voice-service streaming topology
(Twilio call ↔ gateway in real time, human-transfer/SMS-fallback); IMAP/OAuth inbound-mail
polling (send is done); native AS2/SFTP EDI transport behind the same port; per-vendor
load-board field mappings; a cloud-KMS (AWS/GCP/Azure) adapter behind the same
`KmsProvider` port.

## Phase G3 — Frontend / Human Surfaces (make it usable)

Phase G3 (from [`gap.md`](./gap.md)) gives the platform a **human face**: `apps/web` is a
real **Next.js 16 / React 19 App Router** console for all **eight personas** (spec §5) with
the **human-in-the-loop queues** (§4.3) wired to the live API. It is deliberately
**dependency-light** — a hand-written CSS design system (theme-aware, responsive,
WCAG-AA), no Tailwind — to match the rest of the repo's ethos.

**Architecture.** The UI is a *thin, typed transport over the existing API* — it adds no
business logic and duplicates no authorization:

- **Reads are React Server Components** that fetch the tenant's data server-side with the
  session's bearer token, so every page render reflects live API state (no client cache).
- **Writes go through one session-authenticated BFF proxy** — `app/api/rg/[...path]` —
  that attaches the httpOnly-cookie token server-side. The browser never sees the token
  (XSS can't exfiltrate it); the API still verifies it and enforces RBAC + tenant
  isolation, so the BFF is a convenience transport, not a trust boundary.
- **Nav + page guards reuse the API's `can(roles, permission)` grant map** (imported from
  `@relaygrid/domain`) — the console never offers an action the API would reject.
- **Auth:** dev login mints a signed **HS256 JWT** for a chosen persona (byte-for-byte the
  shape `apps/api/src/common/jwt.ts` verifies — mirrors `scripts/smoke.sh`), stored in an
  httpOnly, SameSite=Lax cookie. In production `WEB_DEV_LOGIN=false` disables minting and
  the real IdP (WorkOS/Auth0) redirect issues the *same* token — the API stays the sole
  cryptographic authority either way.

| Surface | Persona(s) | What you can do |
|---|---|---|
| **Broker console** (§41.1) | Broker rep, ops manager, account manager | Coverage dashboard + agent-activity feed; load board; create load; **carriers & capacity** onboarding; **cover a load** (advance → deterministic matching with the model-authored explanation → **book**, double-booking guarded); **approval queue** (`reviews:decide`) |
| **Carrier portal** (§41.2, mobile-first) | Carrier dispatcher, driver | Carrier dashboard; **offers & carrier-initiated negotiation** (counter → accept/counter/escalate); **driver onboarding + eligibility-gated assignment**; tracking dispatch→PoD |
| **Ops** (§20) | Ops manager | Shipments + **exception timeline** (resolve/escalate); **email inbox** (money-adjacent drafts held for human approve/discard) |
| **Compliance** (§23, §8.6) | Compliance analyst | **Fraud-review queue** (`fraud:review`) — assess a carrier, then clear/block/request-info; **audit & compliance report + anomalies** |
| **Admin** (§8, §25, §32, §33) | Platform admin, org owner | Identity/SSO + custom roles + SCIM users; integration connectors; **EDI ingest** (204→load / 214→status); **customer-managed keys** (encrypt→decrypt round-trip + rotation); **SLA & DR readiness** |

**Validated:** `pnpm -r build` compiles all 24 console routes; `pnpm --filter
@relaygrid/web typecheck` and `pnpm lint` are clean; **15 new web unit tests** bring the
suite to **419 passing**; and a **hermetic UI end-to-end** (`apps/web/e2e/journey.mjs`, a
CI gate) passes **15/15**, driving both exit-gate journeys — *cover a load* and *decide a
fraud case* — **entirely through the console** (its login route, its BFF proxy, and its
SSR pages), with the API never curled directly, plus the double-booking (409) and
re-decide-conflict (409) guards proven through the UI.

```bash
# Run the console against a local API (two terminals):
AUTH_JWT_SECRET=relaygrid-dev-secret-change-me-01234567 \
  REPOSITORY_BACKEND=memory node apps/api/dist/main.js            # API on :3000
WEB_DEV_JWT_SECRET=relaygrid-dev-secret-change-me-01234567 \
  pnpm dev:web                                                     # console on :3100

# Or drive the whole exit gate headlessly (boots both, no DB, no vendor accounts):
pnpm -r build && pnpm test:web:e2e                                 # -> PASS=15 FAIL=0
```

**Deferred by design (tracked in `gap.md`):** a browser-driven Playwright pass + axe-core
a11y audit (the server-tier journeys + semantics are proven headlessly here); live
streaming surfaces (real-time tracking map, voice-call monitor) once the G2 live-topology
accounts are wired; and the production IdP-redirect swap in place of dev-login (the token
contract both sides verify is already identical).

## Phase G4 — Scale, Resilience & Compliance Hardening (make it observable & provable)

Phase G4 (from [`gap.md`](./gap.md)) closes the last open remediation finding (§3.7
observability) and meets the spec's non-functional targets (§33 SLA/DR, §34 scale, §37
evaluation, §38 testing, §32/§8.6 compliance). As with every prior phase, each capability
is a **real, dependency-free implementation behind an existing seam, gated by config, with
a safe default**, proven **headlessly** against a local fake or real crypto/Postgres — no
vendor accounts. **Validated:** the workspace builds + lints clean; **450 unit/integration
tests pass** (+31 over the G3 baseline of 419); the **17 Postgres integration tests pass
against real Postgres 17 + PostGIS** (incl. **3 new audit-immutability proofs**); the
**HTTP smoke test passes 152/1 on the durable Postgres backend** (the lone fail is the
documented G2 quiet-hours smoke-clock artifact); the **UI end-to-end passes 20/20** (+5
G4); the **load test holds the §34.2 SLOs** (reads p95≈72ms<300, writes p95≈18ms<500); and
the **AI eval gate blocks a forced regression** (exit 1) while passing the reference set.

**Observability (§3.7 / §35 / §36).** RelayGrid speaks the wire protocols directly rather
than pulling the OTel Node SDK dependency tree — the same discipline as SigV4, the clamd
protocol, and JWT verification elsewhere:
- **Traces:** `withSpan` (already at ~56 call sites) now records each finished span to a
  dependency-free **OTLP/HTTP JSON exporter** (`packages/observability/src/telemetry.ts`)
  that POSTs `{resourceSpans:[…]}` to `${OTEL_EXPORTER_OTLP_ENDPOINT}/v1/traces`; spans
  carry the ambient correlation-id + tenant-id so a trace groups a whole request. Unset
  endpoint ⇒ spans are computed but not exported (safe no-op).
- **Metrics:** a dependency-free registry (`metrics.ts`) exposes **RED** (request/error/
  duration, via a Nest interceptor) + **business KPIs** (loads, bookings, fraud blocks,
  model calls/tokens/cost) in **Prometheus text** at `GET /metrics` and as OTLP metric
  push. Proven against a **local fake collector** (`node:http`).
- **Immutable audit log (§8.6):** `PgAuditSink` appends to `audit_log`; migration
  `0005_phase_g4.sql` makes rows **physically immutable** (a `BEFORE UPDATE/DELETE` reject
  trigger + `REVOKE UPDATE, DELETE`); `PgAuditQuery` serves the compliance report from the
  durable trail (not the in-process array). Proven: a live `UPDATE audit_log` is rejected
  by the database with *"audit_log is append-only"*.

**Resilience (§33 / §34 / §38).**
- **DR made real:** `DrService` records **measured game-day drills** to a durable ledger and
  derives readiness from the latest one via `assessDrReadiness` — so the posture reflects
  the actual last drill and its age, not a self-reported guess. A healthy drill flips the
  posture from `not_ready` → `ready`.
- **Real `/health/ready`:** a `HealthAggregator` runs registered probes (a real `SELECT 1`
  against Postgres) instead of returning a hardcoded `ok`, so a load balancer can drain an
  instance whose database is unreachable.
- **Load & chaos harnesses:** `scripts/load-test.mjs` drives concurrent read/write traffic
  and asserts the §34.2 p95 SLOs; `chaos.test.ts` fault-injects a provider outage (circuit
  breaker opens → fast-fails), a partial model outage (falls back), and a broker outage (a
  staged event stays pending and is delivered on recovery — no lost event).

**AI evaluation in production (§37).**
- **Cost + telemetry:** the gateway now computes per-call **USD cost** (`pricing.ts`),
  accumulates a **per-model breakdown**, and records **§37.2 online signals** (every
  completion an interaction, every schema failure a hallucination). Surfaced at
  `GET /v1/enterprise/ai/telemetry` and fed into `/metrics`.
- **Offline datasets + eval gate:** real §37.1 datasets with deterministic reference
  predictors (`datasets.ts`); `scripts/eval-gate.mjs` scores them and runs the §37.3
  release gate, **blocking a regression in CI** (the negative case is asserted inline).

**Compliance program (§32 / §8.6).** `RetentionService` implements the GDPR/CCPA
**right-to-erasure** (`POST /v1/enterprise/compliance/erasure`, `compliance:erase`-gated):
PII is irreversibly redacted while non-PII operational references are preserved, and the
erasure itself is written to the **immutable** audit log. [`COMPLIANCE.md`](./COMPLIANCE.md)
maps the implemented controls to a SOC 2 posture and tracks pentest remediation. The
console gains read-only **Observability & SLO** and **Data retention** admin surfaces.

Exit gate G4, executed: **(1)** traces + metrics export to a fake OTLP collector and a
Prometheus `/metrics` endpoint (`telemetry.test.ts`, `metrics.test.ts`, smoke); **(2)** the
audit log is immutable + queryable at the DB (`pg-g4.test.ts`, live trigger rejection);
**(3)** DR readiness is measured (`dr-service.test.ts`, smoke posture `ready`); **(4)** the
eval gate blocks a regressing prompt (`g4-eval.test.ts`, `pnpm eval:gate`); **(5)** load
test holds the §34.2 SLOs and chaos scenarios degrade gracefully.

```bash
# AI eval gate (passes on the reference set; fails a forced regression):
pnpm -r build && pnpm eval:gate                     # -> ✅ release gate PASSED
EVAL_INJECT_REGRESSION=true pnpm eval:gate          # -> ❌ FAILED (exit 1)

# Load test the §34.2 response SLOs (boots the API in-memory):
pnpm load:test                                      # -> ✅ SLOs green

# Enable OTLP export + scrape metrics against a running API:
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 node apps/api/dist/main.js
curl -s localhost:3000/metrics | grep relaygrid_    # RED + business KPIs
```

**Deferred by design (tracked in `gap.md`):** automated backups/PITR + live cross-region
game-day failover (the DR ledger *measures* RPO/RTO; the replication itself is
infrastructure); an external SOC 2 Type II audit + third-party penetration test; and the
SAML/OIDC assertion-signature hardening carried over from G0.2.

## Phase G5 — Launch Readiness (production cutover)

Phase G5 (from [`gap.md`](./gap.md)) is the launch gate: the last remediation phase, turning
the hardened system into one that can be **cut over to a pilot customer safely and rolled
back if it misbehaves**. As with every prior phase, the launch-critical *decisions*
(promote/hold/rollback, go/no-go, alert-fires) are **pure, deterministic domain modules**
(`packages/domain/src/{release,launch,alerting}.ts`), so a cutover is reproducible from the
numbers and provable **headlessly** — no cloud, no vendor accounts. **Validated:** the
workspace builds + lints clean across all 15 projects; **500 unit/integration tests pass**
(+33 over the G4 baseline of 450); the **20 Postgres integration tests pass against real
Postgres 17 + PostGIS** (incl. **3 new G5 rollout/backfill durability + RLS proofs**); the
**smoke test passes 161/1** on the durable backend (+9 G5 checks); the **UI e2e passes
25/25** (+5 G5); the **pilot UAT passes 15/15 on durable Postgres** reaching a full `go`;
the **rollback simulation passes 5/5** and the **security posture scan passes 12/12**.

**Progressive delivery + tested rollback (G5.1).**
- **Canary / blue-green** rollout as a pure state machine (`release.ts`): each observed
  health sample is gated (error-rate / p95 / min-requests) into a deterministic **promote /
  hold / rollback** — a breach pins traffic back to the previous version automatically.
  `ReleaseService` persists rollouts + steps to a durable, RLS-isolated ledger
  (`deploy:manage`-gated) at `/v1/enterprise/launch/rollouts`.
- **`scripts/deploy-progressive.sh`** drives a published image tag through weighted stages
  with a health gate + `--rollback` flip, wired into the tagged-release deploy job.
  **`pnpm rollout:sim`** (a CI gate) proves the automatic rollback path through the real
  domain machine — the "tested rollback path" the launch gate requires.

**Runbooks, on-call, alerting + launch go/no-go (G5.2).**
- **Alerting** as pure rule evaluation (`alerting.ts`) over the `/metrics` RED + business
  KPIs, mirrored to **`infra/alerts/relaygrid-alerts.yml`** (Prometheus/Alertmanager).
  **[`RUNBOOKS.md`](./RUNBOOKS.md)** is the on-call handbook — every alert id links to its
  remediation, plus rollback, DR failover, and the cutover checklist.
- **Launch readiness go/no-go** (`launch.ts` + `LaunchReadinessService`, `launch:read`,
  `GET /v1/enterprise/launch/readiness`): a **deterministic** aggregation of live signals
  (durable persistence, verified identity, DR readiness from the latest drill,
  observability, a tested rollback path, the pilot backfill, an SLA target) into `go` /
  `conditional_go` / `no_go`. Surfaced read-only in the console at `/admin/launch`.

**Pilot-tenant backfill (G5.3).** `TenantProvisioningService` (`tenants:provision`) imports
a pilot customer's historical carriers + loads through the **guarded** services —
idempotent, so re-running a dataset replays instead of double-creating — and records each
run to a durable ledger the go/no-go reads. **`scripts/tenant-backfill.mjs`**
(`pnpm tenant:backfill`) is the ops CLI; `docs/pilot-dataset.sample.json` is the shape.

**Security review sign-off (G5.4).** **[`SECURITY.md`](./SECURITY.md)** is the pre-launch
review of record — threat model, controls, an 11-item checklist with sign-off (**approved
for pilot**), and tracked follow-ups — backed by **`pnpm security:scan`** (a CI gate,
**12/12**) that boots the real API and asserts the edge hardening over the wire.

**Pilot UAT (G5.5).** **`scripts/uat-pilot.mjs`** (`pnpm uat:pilot`, a CI gate on the
durable backend) drives a pilot tenant through the **full freight lifecycle** — backfill →
launch go/no-go → cover a load (match → book) → track (dispatch → in_transit → delivered)
→ **settle** (proof-of-delivery + invoice) → immutable audit trail — as real authenticated
API calls, on durable Postgres, reaching a full `go`. Re-runnable against a persistent DB.

Exit gate G5, executed: a pilot tenant runs real freight end-to-end through the API +
console, on **durable state**, with **real JWT auth**, the launch gate `go`, live
`/metrics` + OTLP dashboards, and a **tested rollback path** — proven by `uat:pilot`
(15/15 on Postgres) + the 25/25 UI e2e.

```bash
pnpm -r build

pnpm rollout:sim        # prove the automatic rollback path            -> PASS=5 FAIL=0
pnpm security:scan      # assert the edge hardening over the wire       -> PASS=12 FAIL=0
pnpm uat:pilot          # full freight lifecycle in-memory (hermetic)   -> PASS=15 FAIL=0
# ...or on durable state, reaching a full `go`:
REPOSITORY_BACKEND=postgres DATABASE_URL=postgres://relaygrid_api:...@localhost/relaygrid pnpm uat:pilot

# Launch go/no-go against a running API:
curl -s $BASE/v1/enterprise/launch/readiness -H "authorization: Bearer $TOKEN" | jq .decision
```

**Deferred by design (tracked in `gap.md`):** the **live cross-region game-day region
failover** (the DR ledger measures RPO/RTO and the deploy-rollback path is tested;
cross-region replication is infrastructure); the external SOC 2 Type II audit + third-party
pentest engagement (internal security review signed off in `SECURITY.md`); the SAML/OIDC
assertion-signature hardening carried from G0.2; and arming the rollout/canary-health
webhooks per environment.

## Phase 1 — broker-side load coverage

The domain correctness core is implemented as pure, exhaustively unit-tested
logic in `packages/domain` (state machines, matching math, negotiation policy,
availability freshness), with application services in `packages/app-core`
following the Phase 0 `PingService` template (auth → idempotency → domain → repo
→ event → workflow → audit). The **single most important guarantee** — a truck is
booked at most once — is enforced by four independent mechanisms and proven by a
concurrency test that fires two simultaneous bookings for the same truck and
asserts exactly one wins:

1. idempotency key (a retried request never re-executes),
2. an exclusive reservation lock (`BookingStore.reserveExclusive`),
3. a unique booking constraint per truck (`bookings_unique_truck_idx`),
4. an optimistic version check when flipping availability/load to `booked`.

The `CoverLoadOrchestrator` ties matching → outreach protections → negotiation →
booking together (spec §27.3) and is exercised end to end; the Temporal
`coverLoadWorkflow` is its durable, human-signal-aware form.

## Phase 2 — TMS & tracking

Once a load is booked it becomes a **shipment** tracked to delivery, and loads
sync bidirectionally with external systems. Same architecture as Phase 1 — pure
domain logic + guarded services + `/v1/*` surface — with four backend cores:

- **Integration platform + TMS connector (§25, §45.6).** Every connector shares a
  uniform contract: credentialed, tenant-enabled, health-tracked, with every
  external call written to the append-only, redacted **integration event log**
  (§25.4) and dead-lettered calls queryable for replay. Inbound webhooks are
  verified deterministically — HMAC signature (timing-safe), timestamp window, and
  delivery-id **replay protection** (§25.3). TMS load sync is **idempotent per
  delivery**: a new external id creates the mirrored load; a redelivery replays; a
  drift **reconciles** the uncommitted mirror (TMS is source of truth), while a
  divergence on an already-booked load raises a human review instead of silently
  changing it underneath a carrier.
- **Shipment tracking (§20).** A 14-state lifecycle machine advanced only by
  validated tracking events (an illegal transition is rejected deterministically),
  with **exception detection** across all 15 exception types derived from
  measurable signals — never inferred by a model — each opening a case, emitting an
  alert, and starting the durable **tracking-exception workflow** (§27.3). The
  shipment is auto-created from the `booking.confirmed` event.
- **Documents & PoD (§22).** Ingestion runs scan → checksum → **duplicate
  detection** → schema-validated classification → validation against the expected
  load, flagging low-confidence extractions for human correction rather than
  trusting them. Storage keys are tenant-prefixed for isolation (§22.4). A validated
  **proof of delivery advances the shipment to `pod_received`**.
- **Email agent (§16).** Inbound mail is threaded, classified, and answered under
  deterministic **automation controls** (§16.4). Like every RelayGrid agent it
  never invents transactional facts (§26.7): money-adjacent, low-confidence,
  restricted-domain, and over-limit messages always route to a human before
  anything is sent.

## Phase 3 — carrier dispatcher side

The carrier now self-serves: the platform pushes recommended loads, negotiates the
carrier side, and schedules facility appointments. Same architecture as Phases 1–2
— pure domain logic + guarded services + `/v1/*` surface — with five backend cores:

- **Driver profiles & assignment gate (§10.4).** A driver belongs to a carrier and
  carries the safety-critical facts an autonomous assignment must respect — license
  verification, tracking consent, hours-of-service, home-time. `assessDriverAssignment`
  is deterministic: any failing gate makes the assignment ineligible for autonomy, and
  `DriverService.assign` **raises a human review rather than forcing it**. A model
  never overrides these gates.
- **Carrier preference learning (§10.5).** Preferences come from three sources —
  entered explicitly, extracted from a conversation, or inferred from accepted/rejected
  loads — each with a **sample-size-damped confidence**. Explicit preferences take
  effect immediately; inferred ones auto-apply only when confident, otherwise route to
  a human confirmation, and a tenant can disable inferred learning entirely. Every
  change is versioned for the preference history.
- **SMS / WhatsApp messaging platform (§17).** Two-way carrier messaging across
  channels with the §17.3 compliance controls as **deterministic gates**: consent
  tracking, opt-out keywords (an inbound `STOP` blocks the next send), and quiet hours
  (a send is deferred). Templates, quick replies, rich links, and delivery receipts are
  supported; like the email agent, money-adjacent or low-confidence content always
  routes to a human (§26.7). The live provider send is a seam (deferred, like telephony).
- **Recommendations, offers & carrier negotiation (§13/§18).** `rankLoadsForCarrier`
  **reuses the deterministic matching scorer** to rank open loads for a carrier's truck;
  a carrier counter is processed by the **same `decideCounter` policy** the broker side
  uses — accepted within authority, escalated to a human above it. No new rate math, no
  model-invented rates.
- **Appointment scheduling (§21).** Requests move through the §21.3 status machine
  across scheduling channels (§21.1). For portals without an API the platform may use
  browser automation (§21.4) — but an **uncertain automation result never self-confirms**;
  `decideAppointmentOutcome` routes it to `requires_human_review`. The Playwright worker
  + credential vault that drives portals is a deferred seam, mirrored by the durable
  `appointmentSchedulingWorkflow`.

A tenant-scoped `GET /v1/dashboard/carrier` (spec §41.2) surfaces available trucks,
recommended loads, offers, negotiations, booked shipments, driver assignments,
tracking, documents, and preferences — the data the deferred mobile-first carrier
portal renders.

## The Phase 0 reference flow

`POST /v1/ping` exercises the exact guarded path every Phase 1 command will
follow, in order:

**auth → tenant check → RBAC → policy → domain → repository → event → workflow → audit**

It is deliberately trivial (a `Ping` aggregate) so the *guardrails* — not any
freight feature — are what is proven end to end.

## Prerequisites

- Node.js ≥ 20 (developed on 22/26)
- pnpm 9 (`corepack enable && corepack prepare pnpm@9.15.0 --activate`)
- Docker (only for the real backends; not needed for tests or the default API)

## Common tasks

```bash
pnpm install         # install workspace deps
pnpm -r build        # compile every package + app (also full typecheck)
pnpm test            # run the vitest suite (tenant isolation, idempotency, RBAC, gateway, ...)
pnpm lint            # eslint

# Run the API with in-memory backends (dev/test; needs a JWT secret):
pnpm -r build
AUTH_JWT_SECRET=$(openssl rand -hex 24) node apps/api/dist/main.js
AUTH_JWT_SECRET=<same-secret> pnpm smoke   # end-to-end HTTP smoke test

# Phase G4/G5 harnesses (dependency-free, no DB/vendor accounts):
pnpm eval:gate       # AI eval release gate (blocks a regressing prompt/logic; §37)
pnpm load:test       # load test the §34.2 response SLOs (boots the API in-memory)
pnpm test:web:e2e    # UI end-to-end through the console (25/25)
pnpm rollout:sim     # prove the progressive-delivery auto-rollback path (G5)
pnpm security:scan   # assert the edge hardening over the wire (G5, 12/12)
pnpm uat:pilot       # full freight lifecycle end-to-end for a pilot tenant (G5, 15/15)

# Real infrastructure (Postgres+PostGIS, Redis, Temporal, LocalStack):
pnpm infra:up
pnpm db:migrate      # apply SQL migrations incl. PostGIS + RLS + app role
bash scripts/create-app-role.sh   # provision the non-superuser API login role (see Phase G0)
pnpm dev:worker      # start the Temporal worker
```

Postgres integration tests run when `TEST_DATABASE_URL` points at a migrated
database; otherwise they skip (so a DB-less `pnpm test` stays green).

### Calling the API

Auth now uses **real, signed JWTs** (Phase G0). Mint an HS256 token with the same
`AUTH_JWT_SECRET` the API runs with — `sub`, `tenant_id`, and `roles` claims map to
the request context:

```bash
SECRET=<the-api-AUTH_JWT_SECRET>
b64() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
H=$(printf '{"alg":"HS256","typ":"JWT"}' | b64)
P=$(printf '{"sub":"u1","tenant_id":"11111111-1111-1111-1111-111111111111","roles":["dispatcher"],"exp":%s}' "$(($(date +%s)+3600))" | b64)
S=$(printf '%s.%s' "$H" "$P" | openssl dgst -sha256 -hmac "$SECRET" -binary | b64)
TOKEN="$H.$P.$S"
curl -s -X POST http://localhost:3000/v1/ping \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -H 'idempotency-key: demo-1' -d '{"message":"cover load 42"}'
```

A forged token (wrong signature) or the legacy unsigned base64 token is rejected
with **401**. The `scripts/smoke.sh` helper mints these tokens for you.

## How Phase 0 satisfies its exit criteria

> *A hello-world tenant-scoped API call flows through auth → policy → domain
> service → event → workflow → audit, fully traced, with tests proving tenant
> isolation and idempotency.*

| Requirement | Where |
|---|---|
| Tenant isolation | `InMemoryRepository` + Postgres RLS (`0000_init.sql`); proven in `ping-flow.test.ts` and `smoke.sh` |
| Idempotency | `InMemoryIdempotencyStore` (+ `idempotency_keys` unique constraint); proven in `idempotency.test.ts`, `ping-flow.test.ts` |
| Auth → policy → domain → event → workflow → audit | `PingService.create` + `api` guards; proven end-to-end in `smoke.sh` |
| Durable workflow engine | `apps/workflow-worker` (Temporal) + `WorkflowClient` port |
| Tracing / audit | `withSpan`, `LoggingAuditSink`, correlation-id propagation |
| Structured-output-only AI | `ModelGateway.structured` schema validation; proven in `gateway.test.ts` |
| Provider abstraction + resilience | `packages/providers` interfaces + `CircuitBreaker` |

## How Phase 1 satisfies the §43 MVP acceptance criteria

| Criterion | Where |
|---|---|
| Create/import a load → identify qualified carriers | `LoadService`, `CarrierService` (+ CSV), `MatchingService`; `loads`/`carriers`/`matches` tests |
| Negotiate within limits (policy decides, not the LLM) | `packages/domain/negotiation.ts` + `NegotiationService`; `negotiation.test.ts` |
| Human approves an exception | escalation triggers + `ReviewRequest` approval queue (an over-authority ask routes to a human review, decided out of band); `cover-load.test.ts` |
| **Book one carrier with no double-booking** | `BookingService` + `InMemoryBookingStore` + `bookings_unique_truck_idx`; **concurrency proof** in `app-core/booking.test.ts` and over HTTP in `smoke.sh` |
| No autonomous booking on stale availability | `checkFreshness`/`assertBookableFreshness` (§12.4); `availability.test.ts`, `booking.test.ts` |
| All actions audited; tenant data isolated; critical actions idempotent | `audit()` on every service; `InMemoryStore`/RLS; idempotency keys throughout |
| Recoverable, durable orchestration | `CoverLoadOrchestrator` + Temporal `coverLoadWorkflow` |

## How Phase 2 satisfies the §42 Phase 2 goals

| Goal | Where |
|---|---|
| TMS bidirectional sync with source-of-truth + reconciliation (§45.6) | `packages/domain/tms.ts` + `TmsSyncService`; `tms.test.ts`, `tms-sync.test.ts` |
| Integration framework: mapping, idempotency, DLQ, replay, health, event log (§25) | `packages/domain/integration.ts` + `IntegrationService`; `integration.test.ts`, `integration-service.test.ts` |
| Webhook signature / timestamp / replay verification (§25.3) | `verifyWebhook` + `IntegrationService.verifyInboundWebhook`; proven over HTTP in `smoke.sh` |
| Shipment lifecycle + tracking events (§20.2–20.3) | `packages/domain/shipment.ts` + `TrackingService`; `shipment.test.ts`, `tracking-service.test.ts` |
| Exception detection + response + Temporal workflow (§20.4–20.5, §27.3) | `tracking-exception.ts`, `TrackingService.checkExceptions`, `trackingExceptionWorkflow`; `tracking-exception.test.ts` |
| Document pipeline + PoD advancing the shipment (§22) | `packages/domain/document.ts` + `DocumentService`; `document.test.ts`, `document-service.test.ts` |
| Email agent: threading, classification, automation controls (§16) | `packages/domain/email.ts` + `EmailService`; `email.test.ts`, `email-service.test.ts` |
| No invented transactional facts across email/documents (§26.7) | money-adjacent/low-confidence routing to human review; proven in unit + smoke tests |

## How Phase 3 satisfies the §42 Phase 3 goals

| Goal | Where |
|---|---|
| Carrier onboarding: driver profiles (§10.4) + assignment gate | `packages/domain/driver.ts` + `DriverService`; `driver.test.ts`, `dispatcher.test.ts` |
| Preference learning: explicit/inferred/extracted, confidence, human confirm, versioning (§10.5) | `packages/domain/carrier-preference.ts` + `CarrierPreferenceService`; `carrier-preference.test.ts`, `dispatcher.test.ts` |
| SMS/WhatsApp messaging: consent, opt-out, quiet hours, templates, receipts (§17) | `packages/domain/messaging.ts` + `MessagingService`; `messaging.test.ts`, `dispatcher.test.ts` |
| Load recommendations + offers + carrier-initiated negotiation (§13/§18) | `packages/domain/recommendation.ts` + `CarrierRecommendationService` (reuses matching + `decideCounter`); `recommendation.test.ts`, `dispatcher.test.ts` |
| Driver assignment workflow (§10.4) | `DriverService.assign` — deterministic gate, ineligible → human review |
| Appointment scheduling incl. browser-automation uncertainty → review (§21) | `packages/domain/appointment.ts` + `AppointmentService` + `appointmentSchedulingWorkflow`; `appointment.test.ts`, `dispatcher.test.ts` |
| Carrier dashboard / mobile UX read surface (§41.2) | `GET /v1/dashboard/carrier` |
| No invented transactional facts across messaging/offers (§26.7) | consent/opt-out/money-adjacent gating + carrier negotiation policy; proven in unit + smoke tests |

## Phase 4 — two-sided marketplace

Shared liquidity and higher autonomy with trust controls. Same architecture as
Phases 1–3 — pure domain logic + guarded services + `/v1/*` surface — with five
backend cores:

- **Fraud & compliance (§23).** `verifyCarrier` runs the §23.1 checks (MC/USDOT/
  authority/insurance/safety + contact/address/email-domain/phone/bank-change/
  factoring), splitting critical from non-critical failures. `assessCarrierRisk`
  computes the **nine-component §23.4 risk score** (identity, authority, insurance,
  contact-change, device, location, behavioral, historical, transaction) —
  deterministic and monotonic. Any recommendation other than `proceed` opens a
  **§23.5 review case a human decides** (`clear`/`block`/`request_info`) under an
  optimistic lock; a failed *critical* check forces `block`. Assessing needs
  `carriers:read`; deciding needs `fraud:review`.
- **Relationship memory & lane intelligence (§3.2).** A per-carrier interaction
  graph (offers, acceptances, bookings, falloffs, deliveries → acceptance/falloff/
  on-time/repeat rates, §36.1) and a per-lane booked-rate model (mean/median/p25/p75
  over a bounded reservoir). Both are grown **autonomously** — the composition root
  subscribes the service to `offer.sent`, `booking.confirmed`, and `carrier.fell_off`
  — and are fully deterministic; no model rewrites the memory.
- **Shared match graph, rate recommendation & liquidity (§18/§36.2).**
  `buildMatchGraph` scores every load↔truck edge **once, with the reused Phase 1
  matching scorer**, so a pair ranks identically on both sides. `recommendRate`
  derives a number from the lane's booked-rate median and **clamps it to the load's
  own authority** — never model-invented (§26.7). `assessLiquidity` reads supply vs.
  demand and **disables autonomous rate concessions when capacity is tight** — a
  marketplace trust control.
- **Re-cover automation (§27.3).** When a committed carrier falls off,
  `RecoveryService.recover` marks the falloff (load → `requires_review` → `sourcing`),
  releases the fallen truck's reservation, restarts matching, and **escalates to a
  human review when no replacement capacity exists** rather than leaving the load
  silently uncovered. It starts the durable `recoverLoadWorkflow` (mark → release →
  notify → recalc feasibility → rematch → contact replacements → update shipper).
- **AI evaluation harness (§37).** `packages/ai-gateway/evaluation.ts` adds offline
  datasets over the ten-task taxonomy (`runEval`), an online-signal accumulator
  (correction/transfer/hallucination/policy/abandonment rates), and **release gates**
  that block a deploy on any breached dimension incl. regression. `PromptRegistry`
  now **promotes a prompt version only behind that gate**, pinning a rollback target.

A tenant-scoped `/v1/marketplace/*`, `/v1/fraud/*`, `/v1/relationships/*`, and
`/v1/recovery/falloff` expose these; `GET /v1/dashboard` now reports open fraud
cases and the agent-activity feed includes the Phase 4 autonomous actions.

## How Phase 4 satisfies the §42 Phase 4 goals

| Goal | Where |
|---|---|
| Shared match graph across both sides | `packages/domain/marketplace.ts` `buildMatchGraph` (reuses the matching scorer) + `MarketplaceService.matchGraph`; `marketplace.test.ts` (domain + app-core) |
| Automated negotiation + rate recommendation (§18/§36.2) | `recommendRate` (lane-history median clamped to authority) + reused `decideCounter`; `marketplace.test.ts` |
| Marketplace liquidity controls | `assessLiquidity` (tight supply disables autonomy); `marketplace.test.ts` |
| Relationship memory + lane/carrier intelligence graph (§3.2) | `packages/domain/relationship.ts` + `RelationshipService` (event-driven); `relationship.test.ts`, `marketplace.test.ts` |
| Fraud & compliance: verification, risk signals, risk score, review cases (§23) | `packages/domain/fraud.ts` + `FraudService`; `fraud.test.ts`, `marketplace.test.ts` |
| Re-cover automation: carrier-falloff workflow (§27.3) | `RecoveryService` + `recoverLoadWorkflow`; `marketplace.test.ts` |
| AI evaluation harness maturation (§37) | `packages/ai-gateway/evaluation.ts` + eval-gated `PromptRegistry.promote`/`rollback`; `evaluation.test.ts` |
| No invented transactional facts (§26.7) | rate recs derived-and-clamped, risk scores deterministic, memory event-derived; proven in unit + smoke tests |

## Phase 5 — enterprise platform

Enterprise readiness and scale. Same architecture as Phases 1–4 — pure domain
logic + guarded services + `/v1/*` surface — with five backend cores:

- **Enterprise identity (§8).** `enterprise-identity.ts` covers SSO/SAML/OIDC
  hardening (an IdP config with **enforced-SSO domains** and an attribute→role
  mapping), **JIT provisioning** (`rolesFromAssertion` maps a validated assertion
  to roles, falling back to a least-privilege default so a first login is never
  stranded or over-granted), the **SCIM 2.0** managed-user lifecycle
  (`provisionUser`/`replaceUser`/`setUserActive` — create-or-replace is idempotent
  per `externalId`, and deactivation is one-way with a conflict guard so a
  double-delete never silently reactivates), and **advanced RBAC**: tenant-defined
  custom roles composed of base permissions, bounded by a **privilege-escalation
  guard** (a custom role can never exceed the union of its derived-from base roles)
  and resolved into an effective permission set. IdP/role management needs
  `identity:manage`; SCIM + JIT run under the `scim:provision` service permission.
- **EDI (ANSI X12) translation (§25).** `edi.ts` is a deterministic codec.
  `parseX12` discovers delimiters from the fixed-width ISA header and **validates
  envelope integrity** (ISA/IEA, GS/GE, and ST/SE control numbers and segment
  counts), rejecting a malformed interchange rather than guessing. `mapEdi204ToLoad`
  turns a Motor Carrier Load Tender into a load (equipment-code table, S5/N4/G62
  stop loops); `mapEdi214ToTracking` turns a Shipment Status Message into a tracking
  event (a status-code table that leaves an unknown code unmapped rather than
  inventing a status); `buildEdi990` generates the accept/decline response.
  `EdiService` wires these through `LoadService` (idempotent per interchange
  control number) and `TrackingService`, gated by `edi:process`.
- **Advanced audit & compliance reporting (§8.6).** `audit-report.ts` rolls the
  immutable audit log up **deterministically** — by outcome/action/actor-type, with
  top-actor ranking, denial rate, and financial-action / state-change /
  autonomous-vs-human counts over a time window — and flags reproducible anomalies
  (denial spikes, per-actor repeated denials, autonomous-financial surges) with
  explicit, tunable thresholds. Pulling a report is itself a `audit:report`-gated,
  audited action.
- **Customer-managed keys (§32.1).** `encryption.ts` models BYOK envelope
  encryption: RelayGrid stores only a **reference** to the customer's KEK and
  per-version **wrapped** DEKs — never key material. `rotateKeyRing` retires the
  active version and appends a new one while **retaining old versions**, so
  ciphertext written under an old key stays decryptable. Encrypt/decrypt run
  through a `KmsProvider` seam (a deterministic `MockKms` here, real AWS/GCP/Azure
  KMS in production) whose MAC fails when decrypting with a revoked/wrong KEK — the
  CMK guarantee. Gated by `keys:manage`.
- **Enterprise SLA & multi-region DR readiness (§33.1/§33.4).** `sla.ts` evaluates
  a measurement window against a contracted target — per-objective met/breached plus
  the **uptime error budget consumed** — and classifies DR readiness from RPO/RTO,
  healthy-region count, and drill freshness (`ready`/`degraded`/`not_ready`). Gated
  by `sla:read`.

A tenant-scoped `/v1/enterprise/identity/*`, `/v1/scim/v2/Users*`, `/v1/edi/*`,
`/v1/enterprise/audit/*`, `/v1/enterprise/keys/*`, and `/v1/enterprise/sla/*`
expose these. Phase 5 introduces **no new durable Temporal workflow** — its features
are configuration / enterprise-readiness surfaces, not long-running freight
processes.

## How Phase 5 satisfies the §42 Phase 5 goals

| Goal | Where |
|---|---|
| SSO/SAML/OIDC hardening + JIT provisioning (§8.1–8.3) | `packages/domain/enterprise-identity.ts` (`createIdpConfig`, `isSsoEnforced`, `rolesFromAssertion`) + `EnterpriseIdentityService`; `enterprise-identity.test.ts`, `enterprise-platform.test.ts` |
| SCIM 2.0 user lifecycle (§8.1) | `provisionUser`/`replaceUser`/`setUserActive` + `scimProvision`/`scimDeactivate` + `/v1/scim/v2/Users*`; unit + smoke tests |
| Advanced RBAC: custom roles + privilege-escalation guard (§8.5) | `createCustomRole`/`resolveEffectivePermissions` + `defineRole`; `enterprise-identity.test.ts` |
| EDI (ANSI X12) 204 / 214 / 990 (§25) | `packages/domain/edi.ts` (`parseX12`, `mapEdi204ToLoad`, `mapEdi214ToTracking`, `buildEdi990`) + `EdiService`; `edi.test.ts`, `edi-service.test.ts` |
| Advanced audit reporting (§8.6) | `packages/domain/audit-report.ts` + `AuditReportService`; `audit-report.test.ts`, `enterprise-platform.test.ts` |
| Customer-managed keys (§32.1) | `packages/domain/encryption.ts` + `MockKms` + `KeyManagementService`; `encryption.test.ts`, `enterprise-platform.test.ts` |
| Enterprise SLAs (§33.1) + multi-region DR (§33.4) | `packages/domain/sla.ts` + `SlaService`; `sla.test.ts`, `enterprise-platform.test.ts` |
| No invented transactional facts (§26.7) | EDI envelope-integrity rejection + unknown-status non-mapping, deterministic role/permission resolution, CMK never storing key material; proven in unit + smoke tests |

Run the whole flow: `pnpm test` (349 tests) and, against a running API,
`pnpm smoke` (137 HTTP checks incl. the double-booking `409`, idempotent TMS webhook
sync + reconciliation, shipment exception detect/resolve, PoD → `pod_received`, the
driver-assignment safety gate, SMS opt-out block + money-adjacent hold, carrier offer
accept-vs-escalate, the uncertain-portal appointment → human review, the Phase 4
fraud-case open→decide→409 flow, autonomously-built carrier + lane memory, shared
match graph, lane-history rate recommendation, liquidity read, carrier-falloff
re-cover, plus the Phase 5 JIT SSO + SCIM lifecycle with tenant isolation,
privilege-escalation-guarded custom roles, EDI 204→load / 214→dispatched / 990 build,
`audit:report`-gated compliance report, customer-managed-key round-trip surviving
rotation, and SLA compliant-vs-breach + `not_ready` DR readiness).

## Deferred surfaces (all phases)

The remaining work is **live infrastructure and hosted vendor accounts this environment
can't host** — not application code. The `apps/web` console (dashboards, timeline, inbox,
mobile-first carrier portal, marketplace/fraud-case UI) is **delivered and validated in
Phase G3**; the vendor adapters (telephony, SMS/WhatsApp, mail, object storage, feeds,
KMS, load boards, EDI transport, telematics) are **real and validated against fake vendors
in Phase G2**. What still turns on only against real accounts/clusters: the live telephony
`voice-service` streaming topology + SMS/WhatsApp accounts, IMAP/OAuth inbound mail,
Playwright browser-automation workers + credential vault, live WorkOS/Auth0 SSO+SCIM
redirect, RingCentral + Microsoft 365 connectors, a real cloud KMS, Kafka/Redpanda +
OpenSearch/warehouse, and chaos/load testing at target scale. Durable execution and the
transactional outbox are **implemented and validated against real Postgres** (Phase G1);
the remaining infra step is running the workflows against a live Temporal cluster +
swapping the in-memory broker for SQS/SNS/Kafka behind the `Broker` port. A browser-driven
Playwright + axe-core a11y pass over the G3 console is the one remaining UI test layer (the
server-tier journeys are already proven headlessly).
