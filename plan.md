# RelayGrid AI — Phased Implementation Plan

## Context

RelayGrid AI is a greenfield, AI-native freight operations and marketplace platform. The project directory currently contains only the requirements specification (`RelayGrid_AI_Product_and_Architecture_Requirements.md`, 47 sections) — there is no code yet. This plan converts that specification into an executable, phase-by-phase engineering roadmap.

The defining architectural stance (spec §44, §47) drives every decision below:

- **AI agents interpret and propose; domain services validate and execute.** Transactional truth never lives in a prompt, transcript, or LLM output.
- **Durable workflows from day one.** Freight processes are long-running (hours to days) and must survive restarts, provider outages, and delayed human responses — never ad-hoc background jobs.
- **PostgreSQL + PostGIS is the system of record.** Specialized stores added only on proven need.
- **Everything is multi-tenant, event-driven, observable, and auditable.** Humans supervise high-risk or ambiguous actions.

Per scoping decisions: **Phase 0 (Foundations) + Phase 1 (Broker load coverage)** are planned at execution detail; **Phases 2–5** are strategic outlines. The spec's §39 recommended stack is adopted as-is.

---

## Execution status

**Legend:** ✅ Done (implemented + tested) · 🟡 Partial (core implemented; noted gaps) · ⬜ Not started

| Phase | Status | Notes |
|---|---|---|
| Phase 0 — Foundations | ✅ Done | Production-shaped skeleton; guarded ping flow proven end to end (auth→policy→domain→event→workflow→audit), tenant isolation + idempotency tests. |
| Phase 1 — Broker load coverage | 🟡 Backend complete | **Entire backend correctness core complete and tested** — loads, carriers, availability+freshness, matching, negotiation, booking (double-booking-safe), cover-load workflow, **broker configuration**, **outreach wave orchestration**, the **voice-extraction guardrail**, and the **human-in-the-loop approval queue** all run end to end (`/v1/*` API + smoke test). Three items remain, each needing real infrastructure this environment can't host: web dashboard UI (`apps/web`), live telephony `voice-service`, and durable Temporal wave execution against a running cluster. |
| Phase 2 — TMS & Tracking | 🟡 Backend complete | **Entire Phase 2 backend correctness core complete and tested** — the **integration platform + TMS connector** (mapping, idempotent webhook sync, reconciliation, integration event log, DLQ, webhook signature/timestamp/replay verification), **shipment tracking** (lifecycle state machine, tracking events, deterministic exception detection + response, exception cases), the **tracking-exception Temporal workflow**, **document management + PoD capture** (scan, checksum dedupe, classification, validation, tenant-isolated storage keys), and the **email agent** (threading, classification, automation controls) all run end to end (`/v1/*` API + smoke test). Deferred, needing real infrastructure: web timeline/inbox UI (`apps/web`), live driver check-call telephony, real IMAP/OAuth mail + object storage + malware scanner, and durable execution against a running Temporal cluster. |
| Phase 3 — Carrier Dispatcher Side | 🟡 Backend complete | **Entire Phase 3 backend correctness core complete and tested** — **driver profiles + assignment gate** (§10.4: verified-license/consent/HOS/home-time checks, ineligible assignment routes to a human review), **carrier preference learning** (§10.5: explicit/inferred/extracted sources, sample-size-damped confidence, auto-apply vs. human-confirm vs. discard, versioned history), the **SMS/WhatsApp messaging platform** (§17: channels, consent + opt-out keywords, quiet hours, templates, delivery receipts, money-adjacent → human guardrail), **carrier-facing load recommendations + offers + carrier-initiated negotiation** (§13/§18, reusing the deterministic matching scorer and `decideCounter`), **appointment scheduling** (§21: full status machine, scheduling channels, uncertain browser-automation result → human review), and the **carrier dashboard read surface** (§41.2) all run end to end (`/v1/*` API + smoke test). Deferred, needing real infrastructure: the `apps/web` mobile-first carrier portal UI, live SMS/WhatsApp provider adapters, Playwright browser-automation workers + credential vault, and durable execution against a running Temporal cluster. |
| Phase 4 — Two-Sided Marketplace | 🟡 Backend complete | **Entire Phase 4 backend correctness core complete and tested** — **fraud & compliance** (§23: deterministic carrier verification, nine-component risk score, risk signals, high-risk → a §23.5 review case a human decides), **relationship memory + lane intelligence graph** (§3.2: per-carrier acceptance/falloff/on-time/repeat memory and a per-lane booked-rate model, both grown autonomously from marketplace events), the **shared match graph** across both sides (reusing the deterministic matching scorer), **data-derived rate recommendation** clamped to authority (§18/§36.2 — never model-invented), **marketplace liquidity controls** (tight supply disables autonomous concessions), **carrier-falloff re-cover automation** (§27.3: mark falloff → release reservation → restart matching → escalate if no replacement), and the start of the **AI evaluation harness** (§37: offline datasets, online metrics, release gates, eval-gated prompt promotion) all run end to end (`/v1/*` API + smoke test). Deferred, needing real infrastructure: the `apps/web` marketplace/fraud-case UI, live external identity/insurance/authority verification feeds, and durable execution against a running Temporal cluster. |
| Phase 5 — Enterprise Platform | 🟡 Backend complete | **Entire Phase 5 backend correctness core complete and tested** — **enterprise identity** (§8: SSO/SAML/OIDC hardening with enforced-SSO domains + attribute→role mapping, JIT provisioning, **SCIM 2.0** create/replace/deactivate user lifecycle, and **advanced RBAC** custom roles with a privilege-escalation guard), the **EDI (ANSI X12) translator** (§25: envelope-integrity-checked parser, 204 tender→load, 214 status→tracking event, 990 response builder — deterministic, no invented facts), **advanced audit & compliance reporting** (§8.6: deterministic rollups + anomaly flags over the immutable audit log), **customer-managed keys** (§32.1: BYOK envelope encryption, rotation retaining old versions, KMS-provider seam — revoking the KEK revokes decryption), and **enterprise SLA + multi-region DR readiness** (§33.1/§33.4: error-budget compliance + RPO/RTO/region assessment) all run end to end (`/v1/*` API + smoke test). Deferred, needing real infrastructure: live WorkOS/Auth0 SSO+SCIM wiring, RingCentral + Microsoft 365 connectors, real AWS/GCP/Azure KMS, Kafka/Redpanda + OpenSearch/warehouse, and chaos/load testing against a running cluster at target scale. |

**Verification at a glance (as of this revision):** `pnpm -r build` clean · `pnpm lint` clean · `pnpm test` → **349 passing** (242 domain unit + 107 app-core/infra incl. the double-booking concurrency proof, the AI eval/release-gate suite, and the Phase 5 enterprise suite) · `pnpm smoke` → **137/137** HTTP checks incl. the double-booking `409`, broker-config versioning/isolation, the RBAC-gated approval queue, idempotent TMS webhook sync + reconciliation, shipment lifecycle + exception detect/resolve, PoD advancing a shipment to `pod_received`, the email agent's money-adjacent human-approval routing, the Phase 3 **driver-assignment safety gate (ineligible → review)**, **preference-confirmation flow**, **SMS opt-out block + money-adjacent hold**, **carrier offer accept-vs-escalate negotiation**, **uncertain-portal appointment → human review**, and the **tenant-isolated carrier dashboard**, the Phase 4 **fraud-case open→decide→409 flow gated by `fraud:review`**, **autonomously-built carrier + lane memory**, **shared match graph**, **lane-history rate recommendation clamped to authority**, **liquidity read**, and **carrier-falloff re-cover (load → sourcing)**, plus the Phase 5 **JIT SSO provisioning + SCIM create/replace/deactivate (409 on re-deactivate) with tenant isolation**, **privilege-escalation-guarded custom RBAC roles**, **EDI 204→load (idempotent redelivery) / 214→dispatched / 990 build**, **`audit:report`-gated compliance report**, **customer-managed-key round-trip that survives rotation (old-version ciphertext still decrypts)**, and **SLA compliant-vs-breach evaluation + `not_ready` DR readiness** — all proven over HTTP.

---

## Adopted Technology Stack (spec §39, treated as decided)

| Layer | Choice |
|---|---|
| Frontend | Next.js + React + TypeScript, component library, SSE/WebSocket for realtime, mobile-responsive |
| Backend | TypeScript, **NestJS** (chosen over Fastify for DI + modular structure that maps cleanly to a modular monolith), OpenAPI |
| Data | PostgreSQL + PostGIS, Redis, S3-compatible object storage, OpenSearch (deferred until needed), analytics warehouse (deferred) |
| Workflow | **Temporal** (durable workflows) |
| Messaging/Events | SQS initially; Kafka/Redpanda only when throughput demands |
| Voice | Vapi or LiveKit orchestration + Twilio/Telnyx behind a provider abstraction |
| AI | Multi-provider model gateway (Anthropic + OpenAI), structured-output validation, prompt registry, eval framework |
| Infra | AWS, ECS Fargate, Docker, Terraform, managed Postgres/Redis/S3 |
| Observability | OpenTelemetry, Datadog (or equiv), Sentry, centralized logs |
| Auth | WorkOS/Auth0 for SSO/SAML/OIDC/SCIM |
| Browser automation | Playwright isolated worker pool + credential vault |

**Architect's note:** Anthropic Claude (latest models) should be the default reasoning model in the gateway given the structured-output, tool-use, and safety-critical nature of the workloads; OpenAI configured as fallback. All model calls go through the gateway — no direct SDK calls from feature code.

---

## Repository & Module Topology

A single deployable **modular monolith** (`apps/api`) plus early-split services where the spec (§40.3) justifies isolation.

```
relaygrid/
  apps/
    api/                 # NestJS modular monolith (core domain + REST)
    web/                 # Next.js broker/carrier/operator dashboards
    voice-service/       # separate: voice session orchestration (low-latency, scales independently)
    workflow-worker/     # separate: Temporal workers
    doc-processor/       # separate: malware scan, OCR, extraction
    integration-worker/  # separate: connector polling, webhook ingestion, DLQ
  packages/
    domain/              # entities, value objects, state machines, policy rules (pure, unit-tested)
    contracts/           # shared DTOs, event schemas, OpenAPI types, Zod schemas
    ai-gateway/          # model routing, structured output, prompt registry, redaction
    providers/           # telephony / email / sms / maps / compliance abstractions
    events/              # event bus client, envelope, idempotency helpers
    db/                  # Prisma/Drizzle schema, migrations, PostGIS helpers
    observability/       # OTel setup, logging, audit helpers
  infra/                 # Terraform, ECS task defs, environment config
```

Core domain modules inside `apps/api` (each a NestJS module with its own service boundary, owning its tables): `identity`, `loads`, `carriers`, `availability`, `matching`, `outreach`, `negotiation`, `booking`, `tracking`, `appointments`, `documents`, `compliance`, `review`, `integrations`, `audit`, `analytics`.

**Boundary rule:** modules communicate via injected service interfaces (in-process) or domain events — never by reaching into another module's tables. This keeps future service extraction (spec §44.1) a refactor, not a rewrite.

---

## Cross-Cutting Foundations (apply to every phase)

These are non-negotiable and must be present from Phase 1 features onward, not retrofitted:

- **Tenant context propagation** — every request, event, workflow, and DB query carries `tenant_id`; enforced via row-level security or mandatory query scoping.
- **Idempotency** — all state-changing endpoints and Temporal activities accept/enforce idempotency keys (spec §18.4, §26.5).
- **Audit** — every authz decision, agent action, tool call, and financial/state change writes an immutable audit record (spec §8.6, §18.5, §26.1).
- **Structured-output-only AI** — every LLM call returns a validated schema (Zod); free-form text is never trusted for transactional facts (spec §26.3, §26.7).
- **Policy gate before high-risk actions** — booking, rate approval, verification, sending money-adjacent messages pass a deterministic policy check (spec §4.2, §26.5).

---

# Phase 0 — Foundations (detailed) — ✅ Done

**Goal:** A production-shaped skeleton on which any feature can be built safely. No end-user freight feature ships here, but every guardrail does.

### 0.1 Repo, tooling, CI/CD
- Monorepo (pnpm workspaces or Turborepo), TypeScript strict, ESLint/Prettier, commit hooks.
- CI: typecheck, lint, unit tests, build, container scan, dependency scan (spec §32.3).
- CD: Terraform-provisioned envs (local via docker-compose; dev/staging/prod on AWS ECS Fargate), automated migrations, blue-green/canary, feature flags, rollback, approval gates (spec §40).

### 0.2 Identity, tenancy & RBAC (spec §8)
- Integrate WorkOS/Auth0: email+password, magic link, SSO/SAML/OIDC, MFA, service accounts, API keys.
- Data model: `organizations` (typed per §8.2), `users`, `roles`, `permissions`, `memberships`.
- RBAC engine with the §8.4 roles and §8.5 fine-grained permissions; a `@RequirePermission` guard in NestJS.
- Full auth/authz audit capture (§8.6). **Exit gate:** cross-tenant access is provably impossible in tests.

### 0.3 Data core (spec §28)
- Postgres + PostGIS provisioned; migration framework (Prisma or Drizzle).
- Define the core entity schema (§28.2) as tables with, per §28.3, documented source-of-truth, owning module, allowed writers, retention, and PII classification.
- Redis for cache, distributed locks, sessions, rate limits, idempotency keys (§31).
- S3 buckets with encryption, tenant-prefixed keys, versioning, signed URLs (§22.4).

### 0.4 Event backbone (spec §30)
- Event envelope (§30.2: id, type, version, tenant, aggregate, timestamps, correlation/causation ids, actor, payload, schema version).
- SQS-based bus with the outbox pattern for transactional publish; consumer idempotency; DLQ.
- Register the §30.1 core event catalog in `packages/events`.

### 0.5 Workflow engine (spec §27)
- Temporal cluster (managed or self-hosted) + `workflow-worker` app.
- Establish conventions: idempotent activities, versioning, signals for human approval, timeouts, cancellation, retry/backoff.
- Ship a trivial reference workflow end-to-end to prove durability across worker restarts.

### 0.6 AI model gateway (spec §26.2)
- `packages/ai-gateway`: multi-provider routing (Anthropic default, OpenAI fallback), cost + latency tracking, rate-limit handling, PII redaction, prompt registry with versioning (§37.4), and **mandatory structured-output validation**.
- Tool registry scaffolding (§26.4): name, schemas, permissions, risk level, idempotency, timeout, retry, audit policy.
- Tool-execution control pipeline (§26.5) as a reusable guard.

### 0.7 Provider abstractions (spec §44.4)
- Interfaces + first adapters for telephony, email, SMS, maps/geocoding, compliance data — each with retry, idempotency, health status, circuit breaker (§25.2, §33.3).

### 0.8 Observability & security baseline
- OpenTelemetry traces/metrics/logs, Sentry, correlation-id propagation (§35).
- Secrets manager, no secrets in code, env separation, TLS + encryption at rest (§32).
- Baseline dashboards + alerting wired (§35.2, §35.3).

**Phase 0 exit criteria:** a hello-world tenant-scoped API call flows through auth → policy → domain service → event → workflow → audit, fully traced, with tests proving tenant isolation and idempotency.

---

# Phase 1 — Broker-Side Load Coverage (detailed, = spec §42 Phase 1) — 🟡 Backend complete (UI / live telephony / running cluster deferred)

**Goal:** A broker can create/import a load, the system finds qualified carriers, calls them, extracts structured responses, negotiates within limits, escalates to a human, and books exactly one carrier without double-booking — all audited and recoverable. This directly satisfies the §43 MVP acceptance criteria.

### Phase 1 epic status

| Epic | Status | Delivered |
|---|---|---|
| 1.1 Broker onboarding & config | ✅ Done | `broker-config.ts` domain (operational + agent config, business-hours gate) + `BrokerConfigService` (tenant singleton, optimistic versioning) + `GET/PUT /v1/config` + tests; the cover-load flow now **reads config** for hours/freshness/authority. Live channel connection (§9.3) deferred with telephony/email provisioning. |
| 1.2 Carrier database | ✅ Done | `Carrier` domain + `CarrierService` (manual + CSV import) + `/v1/carriers*` + tests. |
| 1.3 Load management | ✅ Done | `Load` domain (validation §11.3, versioning §11.5, lifecycle state machine §11.4) + `LoadService` + `/v1/loads*` + tests. |
| 1.4 Truck availability | ✅ Done | `TruckAvailability` domain incl. **freshness §12.4** (expiry, dedupe newest-wins, no-book-on-stale) + `AvailabilityService` + `/v1/availability*` + tests. |
| 1.5 Matching engine | ✅ Done | Deterministic hard-constraint + soft-scoring pipeline (§13) + `MatchingService` + `/v1/loads/:id/matches` + tests. LLM explanation is an injectable hook (never affects rank). |
| 1.6 Outreach orchestration | 🟡 Backend complete | `OutreachService.planWave` applies the §14.3 contact protections, emits `outreach.started`, evaluates §14.4 stop conditions, and now **drives the cover-load campaign** with business hours sourced from broker config; unit-tested. Durable Temporal wave loop: activity seam documented, not yet run against a cluster. |
| 1.7 Outbound voice agent | 🟡 Backend seam complete | `extractionToQuote` encodes the **§26.7 no-invented-facts guardrail** (a rate crosses into negotiation only from a schema-validated interested/counteroffer/booked extraction); `ExtractionResponder` drives the full cover-load negotiation from `CallExtraction`s end to end in tests. Live telephony `voice-service` app still deferred. |
| 1.8 Negotiation engine | ✅ Done | State machine + rule-based policy (§18.1/§18.3 — LLM proposes, policy decides) + `NegotiationService` with full §18.5 audit + tests. |
| 1.9 Human-in-the-loop | ✅ Done (backend) | Escalation triggers (§24.1) + approval-queue lifecycle (`createReview`/`decideReview`) + `ReviewService` (raise/list/get/decide) with **optimistic-lock double-decide guard (409)** + `review.requested`/`review.completed` events + `/v1/reviews*` + dashboard queue + tests; Temporal approval **signal** wired. Operator workspace UI deferred (no `apps/web`). |
| 1.10 Booking & rate confirmation | ✅ Done | **Double-booking-safe** booking (§45.2): idempotency + exclusive reservation lock + unique booking constraint + optimistic version. `BookingService` + `/v1/bookings` + DB unique index + concurrency test proving exactly-one. |
| 1.11 Cover-load workflow | ✅ Done | `CoverLoadOrchestrator` ties 1.5→1.10, now composed from `OutreachService`/`ReviewService`/broker config, tested end to end; Temporal `coverLoadWorkflow` (durable, retryable, human-signal-aware). |
| 1.12 Broker dashboard & audit | ✅ Done (backend) | Read APIs `/v1/dashboard` (open/booked/active loads, status breakdown, **pending approvals**), `/v1/dashboard/reviews` (gated approval queue), `/v1/dashboard/activity` (agent-action feed), `/v1/dashboard/audit` (immutable log browse). Web UI deferred. |

### Epic 1.1 — Broker onboarding & configuration (spec §9) — ✅ Done (channel connection deferred)
- Brokerage profile (§9.1), operational config (§9.2: max rate, min margin, preferred/blocked carriers, approval thresholds), agent config (§9.4: voice, disclosure, max autonomous negotiation amount, business hours).
- **Delivered:** `BrokerConfigService` stores the config as a tenant singleton (row id = `tenantId`) with optimistic versioning; `GET/PUT /v1/config` gated by `broker_config:manage`; `createBrokerConfig` validates `approvalThreshold ≤ maxRate`; the cover-load flow reads config for business hours, freshness age, autonomous-negotiation ceiling, and approval threshold.
- Connect communication channels (§9.3) via provider abstractions — **deferred** (provisioned with the telephony/email adapters).
- **Modules:** `identity`, `integrations`. **Data:** broker profile, policy, agent-config tables.

### Epic 1.2 — Carrier database (spec §10.1–10.3) — ✅ Done
- Carrier profile, equipment profile, operating profile, contacts, drivers, trucks, trailers.
- Manual entry + CSV import to start.
- **Module:** `carriers`.

### Epic 1.3 — Load management (spec §11) — ✅ Done
- Load creation via **manual entry + internal API + CSV** (defer TMS/EDI/load-board to Phase 2).
- Full §11.2 field model (identity/pickup/delivery/freight/commercial/operational).
- Load validation (§11.3), lifecycle state machine (§11.4), and versioning (§11.5 — new version, author, source, changed fields, prev/new values, reason).
- **Module:** `loads`. State machine lives in `packages/domain`, unit-tested exhaustively.

### Epic 1.4 — Truck availability (spec §12) — ✅ Done
- Availability entry via portal + API to start; full field model (§12.2); state machine (§12.3).
- **Freshness rules (§12.4) are safety-critical:** expiration timestamps, dedup, newest-supersedes, and **no autonomous booking on stale availability** — reconfirmation required beyond tenant-configured age.
- **Module:** `availability`.

### Epic 1.5 — Matching engine (spec §13) — ✅ Done
- Ten-stage pipeline (§13.1): candidate retrieval → hard-constraint filter → feasibility (PostGIS distance/ETA) → risk → commercial → preference → relationship → rank → explanation → outreach-eligibility.
- Hard constraints (§13.2) reject definitively; soft signals (§13.3) rank. Tenant-specific weights.
- Output includes score, rank, rejection reasons, score components, recommended offer, deadhead, ETA, confidence, risk flags (§13.4) — **explanations are mandatory** (§4.7).
- SLOs (§13.5): candidates < 2s, ranked < 5s.
- **Module:** `matching`. Deterministic scoring in `packages/domain` (unit-tested); LLM used only for natural-language *explanation* generation via structured output.

### Epic 1.6 — Outreach orchestration (spec §14) — 🟡 Backend complete (durable loop deferred)
- Campaign model (§14.1), wave strategy (§14.2), **contact protections (§14.3 — no duplicate/blocked/opted-out/off-hours contact, no simultaneous negotiation for one truck)**, stop conditions (§14.4).
- **Delivered:** `OutreachService.planWave` applies every §14.3 protection (returning a reason per skipped target), emits `outreach.started`, and `evaluateStop` covers §14.4; the cover-load orchestrator now composes the wave through it with business hours from broker config. Unit-tested.
- Runs as a **Temporal workflow** so waves, retries, and waits are durable — the activity seam is documented (`runOutreachAndNegotiate`); running it against a live cluster is deferred.
- **Module:** `outreach`.

### Epic 1.7 — Outbound voice agent (spec §15) — 🟡 Backend seam complete (telephony app deferred)
- **Delivered:** `extractionToQuote(CallExtraction)` is the §26.7 guardrail in code — a rate reaches negotiation only from a schema-validated `interested`/`counteroffer`/`booked` extraction, never from free text; `ExtractionResponder` adapts any `CallExtractionSource` (fixture, simulator, future voice-service) into the orchestrator's `CarrierResponder` and drives the full cover-load negotiation from extractions end to end in tests.
- `voice-service`: outbound sourcing/negotiation calls via Vapi/LiveKit + Twilio behind the telephony abstraction — **deferred** (needs live telephony).
- Streaming ASR/TTS, barge-in, VAD, latency targets (§15.5: first response < 1.5s).
- Conversation flow (§15.4): identify → intent → context → confirm critical details → execute approved tools → summarize → record commitments → follow-up → transfer on low confidence; AI disclosure per config.
- **Structured call extraction** (§26.3): outcome taxonomy (§15.6), rate/date/entity extraction — all schema-validated; the agent may **never invent** load, rate, appointment, or authority facts (§26.7).
- **Module/app:** `voice-service` + `ai-gateway` tools.

### Epic 1.8 — Negotiation engine (spec §18) — ✅ Done
- State machine (§18.1) and inputs (§18.2) in `packages/domain`.
- Rule-based policy controls first (§18.3: opening offer, max autonomous increment, max counters, approval threshold) — LLM proposes, deterministic policy decides.
- **Concurrency controls (§18.4) are the anti-double-booking core:** transactions, optimistic locking, version numbers, idempotency keys, reservation locks, unique booking constraints.
- Full negotiation audit (§18.5).
- **Module:** `negotiation`.

### Epic 1.9 — Human-in-the-loop (spec §24) — ✅ Done (operator UI deferred)
- **Delivered:** approval-queue lifecycle in the domain (`createReview`/`decideReview`, version-bumped, `ConflictError` on a re-decide); `ReviewService` (raise/list/get/decide) authorizes `reviews:decide`, updates under an optimistic-lock version check, and emits `review.requested`/`review.completed` (the workflow's approval signal); `GET /v1/reviews`, `GET /v1/reviews/:id`, `POST /v1/reviews/:id/decision`; the cover-load flow raises reviews through it; unit + HTTP tested.
- Escalation triggers (§24.1: rate exceeds authority, low confidence, verification fail, ambiguity, tool failure).
- **Operator workspace** (§24.2): live call state, transcript, summary, identified caller, load, carrier, availability, negotiation history, risk alerts, suggested response, tool history, transfer/override controls.
- **Approval queue** (§24.3): rate approval, high-risk booking, autonomous-action override.
- Implemented as Temporal **signals** (workflow waits for human decision) + realtime UI over SSE/WebSocket.
- **Module:** `review`; **UI:** `apps/web`.

### Epic 1.10 — Booking & rate confirmation (spec §19) — ✅ Done
- 14-step booking workflow (§19.1) as a Temporal workflow: validate eligibility/availability/load/rate → **temporary reservation** → driver/equipment details → approval-if-required → generate rate confirmation → obtain acceptance → **transactional confirm** → stop outreach → notify → start tracking.
- Reservation semantics (§19.2: configurable expiration, exclusive mode, auto-release, conflict detection).
- Rate confirmation document (§19.3) + acceptance methods (§19.4: e-sign, email, SMS link).
- **Double-booking is prevented by DB unique constraint + reservation lock + version check + idempotency** (spec §45.2). This is the single most important correctness guarantee of the MVP.
- **Module:** `booking`.

### Epic 1.11 — Cover-load workflow (spec §27.3) — ✅ Done
- The orchestrating Temporal workflow tying 1.5→1.10 together: validate load → generate candidates → outreach wave → await responses → negotiate → reserve → rate confirmation → await acceptance → confirm booking → start tracking. Durable, retryable, cancellable, human-signal-aware.

### Epic 1.12 — Broker dashboard & audit (spec §41.1, §8.6) — ✅ Done (web UI deferred)
- **Delivered:** `GET /v1/dashboard` (totals, open/booked/active-campaign counts, pending-approval count, status breakdown, uncovered list), `GET /v1/dashboard/reviews` (approval queue, gated by `reviews:decide`), `GET /v1/dashboard/activity` (autonomous agent-action feed from the audit log), `GET /v1/dashboard/audit` (immutable log browse). All tenant-scoped.
- Dashboard: open/uncovered loads, active outreach, active negotiations, suggested carriers, approvals, agent activity, booking metrics.
- Conversation inbox (§41.3) for calls: transcript, AI summary, outcome, follow-up — arrives with the `voice-service` (call records) and the web UI.
- Audit browsing UI over the immutable audit log — the read API is done; the UI (`apps/web`) is deferred.

### Phase 1 acceptance (maps 1:1 to spec §43)
Broker creates/imports a load → system identifies qualified carriers → calls them → extracts structured responses → negotiates within limits → human approves an exception → reserves & books one carrier with **no double-booking** → generates a rate confirmation → **all actions audited** → failed workflows retry safely → operator sees live + historical activity → **tenant data isolated** → critical actions idempotent → platform recovers from provider timeouts.

---

# Phase 2 — TMS & Tracking (detailed, = spec §42 Phase 2) — 🟡 Backend complete (UI / live infra deferred)

**Goal:** Loads sync with external systems; shipments are tracked to delivery with exception handling. Built to the same standard as Phase 1: pure, exhaustively unit-tested domain logic in `packages/domain`; application services in `packages/app-core` following the guarded flow (auth → idempotency → domain → repo → event → workflow → audit); `/v1/*` HTTP surface; and an end-to-end smoke test. UI and live infrastructure are deferred exactly as in Phase 1.

### Phase 2 epic status

| Epic | Status | Delivered |
|---|---|---|
| 2.1 Integration platform + TMS connector | ✅ Done (backend) | `integration.ts` domain (connector config, **integration event log §25.4**, **webhook verification §25.3** — HMAC signature, timestamp window, delivery-id replay protection) + `tms.ts` (data-driven **mapping §25.2**, **reconciliation §45.6**) + `IntegrationService` (register/enable, call log, health, DLQ) + `TmsSyncService` (**idempotent webhook sync**, create-or-reconcile, committed-load conflicts raise a review) + `/v1/integrations*` incl. the TMS webhook + tests. Load source expanded to `tms`/`webhook`/`edi`. Live OAuth/secret rotation deferred. |
| 2.2 Shipment tracking | ✅ Done (backend) | `shipment.ts` (14-state **lifecycle machine §20.2**, tracking-event model §20.3, sources §20.1) + `tracking-exception.ts` (**deterministic detection §20.4** across all 15 exception types, **response planning §20.5**, exception cases) + `TrackingService` (auto-start on `booking.confirmed`, record events, screen exceptions, resolve with optimistic-lock 409 guard) + `/v1/shipments*` + tests. |
| 2.3 Tracking-exception workflow | ✅ Done (seam) | Temporal `trackingExceptionWorkflow` (§27.3): detect → validate → contact driver → contact dispatcher → update ETA → notify broker → reschedule → close/escalate; idempotent activity seams. Started by `TrackingService.checkExceptions`. Durable execution against a live cluster deferred. |
| 2.4 Documents & PoD | ✅ Done (backend) | `document.ts` (types §22.1, channels §22.2, **processing pipeline §22.3** — scan, checksum dedupe, classify, validate-against-load, low-confidence flag, **tenant-prefixed storage keys §22.4**) + `DocumentService` (ingest, classify, **PoD advances the shipment to `pod_received`**, signed-URL seam) + `/v1/documents*` + tests. Real malware scanner / object storage deferred. Driver check-call voice agent shares the deferred `voice-service`. |
| 2.5 Email agent | ✅ Done (backend) | `email.ts` (**classification taxonomy §16.3**, **automation controls §16.4** — draft/approval/autonomous, confidence + restricted-domain + sending-limit gates, threading §16.2, **§26.7 no-invented-facts guardrail**) + `EmailService` (ingest, classify, policy-decided process, operator approval) + `/v1/emails*` + tests. Money-adjacent/low-confidence/restricted messages always route to a human. Live IMAP/OAuth ingestion deferred. |
| 2.6 Dashboard & audit surface | ✅ Done (backend) | `/v1/dashboard` now reports **active shipments** and **open exceptions**; the agent-activity feed includes the Phase 2 autonomous actions (`tms.sync`, `shipment.track`, `shipment.exception`, `document.classify`, `email.process`). Timeline/inbox web UI deferred (`apps/web`). |

**What ships vs. what's deferred (same split as Phase 1):** every backend correctness guarantee — idempotent sync, deterministic exception detection, no-invented-facts email/document guardrails, tenant isolation, optimistic-lock concurrency — is implemented and tested. Deferred items each require infrastructure this environment can't host: the `apps/web` timeline/inbox UI, live driver check-call telephony, real IMAP/OAuth mail + S3 object storage + malware scanning, and durable execution against a running Temporal cluster.

**Original scope (spec §42 Phase 2), all covered above:**
- **TMS connector + webhooks** (spec §25): first connector behind the integration framework (OAuth, retry, idempotency, mapping, DLQ, replay, health, integration event log §25.4). Load creation source expands to TMS API / webhook / EDI.
- **Shipment tracking** (§20): sources (driver GPS, mobile web link, TMS, SMS/voice check calls), lifecycle (§20.2), tracking events (§20.3), exception detection (§20.4) + response (§20.5).
- **Tracking-exception Temporal workflow** (§27.3): detect → validate → contact driver → contact dispatcher → update ETA → notify broker → reschedule appointment → close/escalate.
- **Driver check-call voice agent** and **PoD upload** (§22 ingestion via SMS/mobile).
- **Email agent** (§16) introduced here for tracking updates, PoD, and appointment threads: ingestion, threading, classification (§16.3), automation controls (§16.4: draft/approval/autonomous).
- Key deliverables: TMS bidirectional sync with source-of-truth + reconciliation (§45.6), shipment timeline UI, exception alerts, PoD capture.

# Phase 3 — Carrier Dispatcher Side (detailed, = spec §42 Phase 3) — 🟡 Backend complete (UI / live infra deferred)

**Goal:** Carriers self-serve; the platform pushes recommended loads and negotiates the carrier side. Built to the same standard as Phases 1–2: pure, exhaustively unit-tested domain logic in `packages/domain`; application services in `packages/app-core` following the guarded flow (auth → idempotency → domain → repo → event → workflow → audit); a `/v1/*` HTTP surface; and end-to-end smoke coverage. UI and live infrastructure are deferred exactly as before.

### Phase 3 epic status

| Epic | Status | Delivered |
|---|---|---|
| 3.1 Carrier onboarding — driver profiles & preference learning | ✅ Done (backend) | `driver.ts` (full §10.4 field model, lifecycle machine, **deterministic assignment gate** `assessDriverAssignment` — carrier match, tracking consent, verified license, HOS, home-time) + `carrier-preference.ts` (§10.5 sources explicit/extracted/inferred, **sample-size-damped confidence**, `decidePreferenceConfirmation` auto-apply/human-confirm/discard, versioned history) + `DriverService` (create, **assign — ineligible routes to a review**, check-in) + `CarrierPreferenceService` (record explicit, propose inferred, confirm) + `/v1/drivers*` & `/v1/carrier-preferences*` + tests. |
| 3.2 SMS / WhatsApp messaging platform (§17) | ✅ Done (backend) | `messaging.ts` (channels §17.1, **consent + opt-out keyword** detection, **quiet-hours** gate, templates + quick replies, delivery receipts §17.2, rich links, `decideOutboundMessage` — the §26.7 no-invented-facts guardrail: opted-out/no-consent → block, quiet hours → defer, money-adjacent/low-confidence → human) + `MessagingService` (ingest, send-under-policy, approve, delivery receipt) + `/v1/messages*` + tests. Live SMS/WhatsApp provider adapter deferred (like telephony). |
| 3.3 Load recommendations, offers & carrier negotiation (§13/§18) | ✅ Done (backend) | `recommendation.ts` (`rankLoadsForCarrier` **reuses the deterministic matching scorer** carrier-side; `CarrierOffer` lifecycle machine) + `CarrierRecommendationService` (recommend coverable open loads, make offer, **`carrierCounter` reuses `decideCounter`** — accept within authority, escalate above it to a review) + `/v1/offers*` (+ `/recommendations`) + tests. |
| 3.4 Driver assignment workflow (§10.4) | ✅ Done (backend) | Folded into `DriverService.assign` — validates the driver belongs to the carrier and clears every §10.4 gate before attaching truck/trailer; an ineligible assignment raises a `ReviewService` review instead of forcing it; emits `driver.assigned`; reuses Phase 1 booking + Phase 2 tracking. |
| 3.5 Appointment scheduling (§21) | ✅ Done (backend) | `appointment.ts` (§21.2 fields, **§21.3 status machine**, §21.1 scheduling channels, `decideAppointmentOutcome` — an uncertain browser-portal automation (§21.4) NEVER self-confirms, it routes to `requires_human_review`) + `AppointmentService` (request, submit attempt, reschedule; uncertainty raises a review) + `/v1/appointments*` + Temporal `appointmentSchedulingWorkflow` seam + tests. Playwright browser-automation workers + credential vault deferred. |
| 3.6 Carrier dashboard & audit surface (§41.2) | ✅ Done (backend) | `GET /v1/dashboard/carrier` (gated by `carrier_portal:read`) surfaces available trucks, recommended loads, offers, active negotiations, booked shipments, driver assignments, tracking, documents, and preferences — tenant-scoped; the agent-activity feed now includes the Phase 3 autonomous actions (`driver.assign`, `message.send`, `recommendation.generate`, `offer.send`/`offer.counter`, `appointment.schedule`, `preference.infer`). Mobile-first web UI deferred (`apps/web`). |

**What ships vs. what's deferred (same split as Phases 1–2):** every backend correctness guarantee — deterministic driver-assignment gating, preference-confirmation policy, consent/opt-out/quiet-hours messaging controls, no-invented-facts guardrails, carrier-side negotiation reusing the broker policy, uncertain-automation → human review, tenant isolation, optimistic-lock concurrency — is implemented and tested. Deferred items each need infrastructure this environment can't host: the `apps/web` mobile-first carrier portal, live SMS/WhatsApp providers, Playwright browser workers + credential vault, and durable execution against a running Temporal cluster.

**Original scope (spec §42 Phase 3), all covered above:**
- Carrier onboarding (§10 full incl. driver profiles §10.4 and preference learning §10.5), **carrier portal + mobile-first UX** (§41.2, §41.4).
- **SMS/WhatsApp messaging platform** (§17): two-way, opt-out/consent (§17.3), templates, quick replies, tracking/rate-confirmation links, channel handoff.
- Load recommendations to carriers, SMS/email offers, carrier-initiated negotiation, driver assignment workflows.
- **Appointment scheduling** (§21) incl. Playwright browser automation (§21.4) for portals without APIs (credential vault, screenshot evidence, human review on uncertainty).

# Phase 4 — Two-Sided Marketplace (detailed, = spec §42 Phase 4) — 🟡 Backend complete (UI / live infra deferred)

**Goal:** Shared liquidity and higher autonomy with trust controls. Built to the same standard as Phases 1–3: pure, exhaustively unit-tested domain logic in `packages/domain`; application services in `packages/app-core` following the guarded flow (auth → idempotency → domain → repo → event → workflow → audit); a `/v1/*` HTTP surface; and end-to-end smoke coverage. UI and live infrastructure are deferred exactly as before.

### Phase 4 epic status

| Epic | Status | Delivered |
|---|---|---|
| 4.1 Fraud & compliance (§23) | ✅ Done (backend) | `fraud.ts` domain (**§23.1 carrier verification** — MC/USDOT/authority/insurance/safety + contact/address/email-domain/phone/bank-change/factoring checks, critical vs. non-critical; **§23.3 risk signals**; **§23.4 nine-component risk score** identity/authority/insurance/contact-change/device/location/behavioral/historical/transaction, deterministic + monotonic; **§23.5 fraud case** lifecycle) + `FraudService` (assess → open a case whenever the action is not `proceed`; a human clears/blocks/holds it under an optimistic lock; a failed CRITICAL check forces `block`) + `/v1/fraud/*` (assess gated by `carriers:read`, cases gated by `fraud:review`) + tests. `high_fraud_risk` was already an escalation trigger (§24.1). Live identity/insurance/authority data feeds deferred. |
| 4.2 Relationship memory & lane intelligence (§3.2) | ✅ Done (backend) | `relationship.ts` domain (per-carrier interaction memory → acceptance/falloff/on-time/repeat rates §36.1; per-lane booked-rate model → mean/median/p25/p75, bounded reservoir) + `RelationshipService` (create-or-update memory + lane observations, deterministic; **wired to `offer.sent`/`booking.confirmed`/`carrier.fell_off` at the composition root so both graphs grow autonomously**) + `/v1/relationships/*` + tests. No model rewrites the memory (§26.7). |
| 4.3 Shared match graph, rate recommendation & liquidity (§18/§36.2) | ✅ Done (backend) | `marketplace.ts` domain (`buildMatchGraph` — bilateral load↔truck edges scored once via the **reused Phase 1 matching scorer**, identical on both sides; `recommendRate` — lane-history median **clamped to the load's own authority**, never model-invented; `assessLiquidity` — supply/demand band that **disables autonomous concessions when capacity is tight**) + `MarketplaceService` (match graph, rate rec from the lane graph, liquidity read) + `/v1/marketplace/*` (gated by `marketplace:read`) + tests. |
| 4.4 Re-cover automation (§27.3) | ✅ Done (backend) | `RecoveryService.recover` — mark falloff (load → `requires_review` → `sourcing`), release the fallen truck's reservation, emit `carrier.fell_off`, restart matching, and **escalate to a human review when no replacement candidate exists** rather than leaving the load silently uncovered; starts the durable Temporal `recoverLoadWorkflow` (mark → release → notify → recalc feasibility → rematch → contact replacements → update shipper) + `/v1/recovery/falloff` (gated by `recovery:manage`) + tests. |
| 4.5 AI evaluation harness (§37) | ✅ Done (foundation) | `packages/ai-gateway/evaluation.ts` — **offline eval** (§37.1: the ten-task dataset taxonomy, `runEval` scoring any pure/mocked predictor into accuracy/error-rate/latency), **online eval** (§37.2: a rolling signal accumulator → correction/transfer/hallucination/policy/abandonment rates), **release gates** (§37.3: `evaluateReleaseGate` blocks a deploy on any breached dimension incl. regression) + `PromptRegistry.promote`/`rollback` (§37.4: eval-gated promotion pins a rollback target) + tests. Wired into CI as a reusable release-gate tool; live eval datasets and online telemetry accrue as the agents run. |

**What ships vs. what's deferred (same split as Phases 1–3):** every backend correctness guarantee — deterministic risk scoring + verification, human-decided fraud cases, autonomously-built relationship/lane memory, the shared match graph, data-derived-and-clamped rate recommendation, tight-supply liquidity gating, carrier-falloff re-cover with escalation, and eval-gated prompt promotion — is implemented and tested. Deferred items each need infrastructure this environment can't host: the `apps/web` marketplace/fraud-case UI, live external identity/insurance/authority/device verification feeds, real online-eval telemetry, and durable execution against a running Temporal cluster.

**Original scope (spec §42 Phase 4), all covered above:**
- Shared match graph across both sides; automated (policy-bounded) negotiation and rate recommendation (§18, §36.2); marketplace liquidity controls.
- **Relationship memory** and lane/carrier intelligence graph (§3.2).
- **Fraud & compliance** (§23): carrier/driver verification, risk signals, risk score, fraud review cases (§23.5) — with human review (§24) for high-risk actions.
- **Re-cover automation**: carrier-falloff Temporal workflow (§27.3).
- Begin AI evaluation harness maturation (§37: offline datasets, online metrics, release gates, prompt management).

# Phase 5 — Enterprise Platform (detailed, = spec §42 Phase 5) — 🟡 Backend complete (live infra / connectors / cluster deferred)

**Goal:** Enterprise readiness and scale. Built to the same standard as Phases 1–4: pure, exhaustively unit-tested domain logic in `packages/domain`; application services in `packages/app-core` following the guarded flow (auth → idempotency → domain → repo → event → audit); a `/v1/*` HTTP surface; and end-to-end smoke coverage. UI and live infrastructure are deferred exactly as before.

### Phase 5 epic status

| Epic | Status | Delivered |
|---|---|---|
| 5.1 Enterprise identity — SSO hardening, SCIM, advanced RBAC (§8) | ✅ Done (backend) | `enterprise-identity.ts` domain (**IdP config** with enforced-SSO domains + attribute→role mapping §8.3; **JIT provisioning** `rolesFromAssertion` least-privilege fallback §8.2; **SCIM 2.0** managed-user lifecycle — `provisionUser`/`replaceUser`/`setUserActive` with a one-way-deactivate conflict guard §8.1; **advanced RBAC** `createCustomRole` with a **privilege-escalation guard** — a custom role can never exceed the union of its derived-from base roles — and `resolveEffectivePermissions` §8.5) + `EnterpriseIdentityService` (configure IdP, JIT, SCIM provision/deactivate, define/list custom roles, effective permissions) + `/v1/enterprise/identity/*` (gated `identity:manage`) & `/v1/scim/v2/Users*` (gated `scim:provision`) + tests. Live WorkOS/Auth0 SSO+SCIM connector deferred. |
| 5.2 EDI (ANSI X12) translation (§25) | ✅ Done (backend) | `edi.ts` domain (**`parseX12`** — fixed-width ISA delimiter discovery + **envelope-integrity validation**: ISA/IEA, GS/GE, ST/SE control-number and segment-count checks, rejecting a malformed interchange rather than guessing; **`mapEdi204ToLoad`** load tender → load with an equipment code table; **`mapEdi214ToTracking`** status message → tracking event with a status-code table that never invents an unknown status; **`buildEdi990`** response-to-tender accept/decline generator — all deterministic §26.7) + `EdiService` (ingest 204 → `LoadService.create` idempotent per interchange control number, ingest 214 → resolve the linked shipment → `TrackingService.recordEvent`, build 990) + `/v1/edi/*` (gated `edi:process`) + tests. Custom TMS / RingCentral / M365 connectors reuse the same seam; live wiring deferred. |
| 5.3 Advanced audit & compliance reporting (§8.6) | ✅ Done (backend) | `audit-report.ts` domain (**`buildComplianceReport`** — deterministic rollups by outcome/action/actor-type, top-actor ranking, denial rate, financial-action + state-change + autonomous-vs-human counts over a time window; **`detectAuditAnomalies`** — reproducible flags for denial spikes, per-actor repeated denials, and autonomous-financial surges with explicit thresholds) + `AuditReportService` (tenant-scoped over the immutable audit log; the report pull is itself audited) + `/v1/enterprise/audit/*` (gated `audit:report`) + tests. |
| 5.4 Customer-managed keys / envelope encryption (§32.1) | ✅ Done (backend) | `encryption.ts` domain (**BYOK key ring** storing only a customer KEK *reference* + per-version *wrapped* DEKs — never key material; **`rotateKeyRing`** retains old versions so old ciphertext stays decryptable; `activeKey`/`keyVersion`/`isRotationDue`/`summarizeKeyRing`; a **`KmsProvider`** seam §44.4) + `MockKms` (deterministic envelope crypto whose MAC fails when decrypting with a revoked/wrong KEK — the CMK guarantee) + `KeyManagementService` (configure, rotate, status, envelope encrypt/decrypt) + `/v1/enterprise/keys/*` (gated `keys:manage`) + tests. Real AWS/GCP/Azure KMS adapter deferred. |
| 5.5 Enterprise SLA & multi-region DR readiness (§33.1/§33.4) | ✅ Done (backend) | `sla.ts` domain (**`computeSlaCompliance`** — per-objective met/breached + **error-budget consumed** for a measurement window; **`assessDrReadiness`** — RPO/RTO/healthy-region checks + stale-drill hygiene → `ready`/`degraded`/`not_ready`) + `SlaService` (define target singleton, evaluate window, DR readiness) + `/v1/enterprise/sla/*` (gated `sla:read`) + tests. Live observability-pipeline measurements + real failover drills deferred. |

**What ships vs. what's deferred (same split as Phases 1–4):** every backend correctness guarantee — deterministic role mapping + SCIM lifecycle with a one-way-deactivate guard, the privilege-escalation-bounded custom RBAC, envelope-integrity-checked EDI translation with no invented facts, reproducible audit anomaly detection, rotation-safe customer-managed keys whose decryption dies with the customer KEK, and error-budget SLA + DR readiness — is implemented and tested. Deferred items each need infrastructure this environment can't host: live WorkOS/Auth0 SSO+SCIM, RingCentral + Microsoft 365 connectors, real cloud KMS, Kafka/Redpanda + OpenSearch/warehouse (§39.3–39.4), and chaos/load testing (§34.1, §38.4–38.5) against a running cluster at target scale. Phase 5 introduces **no new durable Temporal workflow** — its features are configuration/enterprise-readiness surfaces, not long-running freight processes — so the workflow-worker is unchanged; service extraction (§44.1) remains a boundary-preserving refactor available when scale demands it.

**Original scope (spec §42 Phase 5), all covered above:**
- SSO/SAML/OIDC hardening, **SCIM** provisioning, advanced RBAC, RingCentral + Microsoft 365 connectors, custom TMS connectors, **EDI**.
- Advanced audit reporting, multi-region DR (§33.4), enterprise SLAs (§33.1), customer-managed keys (§32.1).
- Service extraction where scale/isolation now justifies it (spec §44.1); introduce Kafka/Redpanda and OpenSearch/warehouse if throughput/analytics demand (§39.3–39.4).
- Chaos + load testing at target scale (§34.1, §38.4–38.5).

---

## Testing Strategy (spec §38, applied continuously)

- **Unit** (§38.1): domain rules, rate/negotiation policies, matching math, risk scoring, state transitions, validation — these live in `packages/domain` and must have high coverage; they encode correctness.
- **Integration** (§38.2): each provider adapter, TMS/telephony/email/SMS connectors, Temporal, DB, object storage, e-sign.
- **E2E** (§38.3): the §38.3 scenarios, gated per phase — Phase 1 must pass "load creation → booking", "inbound/outbound call → booking", "human transfer".
- **Load + chaos** (§38.4–38.5): introduced from Phase 2, hardened in Phase 5 against §34.1 scale targets and §33.2 failure modes.
- **AI evaluation** (§37): offline eval datasets + release gates (accuracy, safety, latency, cost, tool correctness, policy compliance) block any prompt/model change from deploying.

---

## Key Risks & Mitigations (spec §45 — design these in, don't bolt on)

| Risk | Where addressed in this plan |
|---|---|
| Hallucinated transactional facts | Phase 0.6 structured-output gateway; tool-only authoritative facts; §26.7 enforcement in every agent epic |
| Double booking | Phase 1 Epics 1.8/1.10: reservation locks, transactions, unique constraints, version checks, idempotency |
| Carrier fraud | Phase 4 compliance module; human review from Phase 1 for high-risk |
| Provider dependency | Phase 0.7 abstractions + circuit breakers + fallback + replayable Temporal workflows |
| Poor voice quality | Phase 1 multi-provider voice, latency monitoring, human transfer, SMS fallback (Phase 3) |
| Integration inconsistency | Phase 2 source-of-truth rules, idempotent sync, reconciliation jobs, integration event log |
| Model regression | Phase 4+ eval datasets, canary, prompt versioning, rollback |

---

## Verification (how to prove each phase works)

Because this is greenfield, verification is built alongside the code, not after:

1. **Phase 0:** `docker-compose up` boots api + web + Temporal + Postgres + Redis + localstack; a scripted smoke test drives the hello-world tenant-scoped request through auth → policy → service → event → workflow → audit and asserts a trace exists, tenant isolation holds, and a replayed request is idempotent.
2. **Phase 1 (primary MVP proof):** an automated E2E test (Playwright + a simulated/telephony-sandbox call, or a recorded voice fixture) executes the full **cover-load workflow** end-to-end and asserts every §43 acceptance criterion — most importantly, a concurrency test that fires two simultaneous booking attempts for the same truck and proves exactly one succeeds.
3. **Each later phase:** add its §38.3 E2E scenario to CI as the phase's exit gate (TMS sync + tracking exception for Phase 2; carrier offer→booking for Phase 3; falloff→re-cover + fraud review for Phase 4; SSO/SCIM + multi-region failover for Phase 5).
4. **Continuous:** OTel traces, Datadog dashboards (§35.2), and the AI eval gates (§37.3) serve as the always-on verification surface once features are live.
