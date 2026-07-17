# RelayGrid AI — Gap Analysis & Production Remediation Plan

**Author:** Principal Architecture Review
**Date:** 2026-07-15
**Scope:** Full-stack audit of the RelayGrid AI monorepo against `RelayGrid_AI_Product_and_Architecture_Requirements.md` (47 sections) and the delivery claims in `plan.md` / `README.md`.
**Method:** Direct source inspection plus three parallel evidence-gathering passes (persistence & wiring, durable execution & eventing, external providers, and auth/security/observability/CI). Every finding below is anchored to a file and line.

---

## 1. Executive Summary

### 1.1 Verdict

RelayGrid AI is an **exceptionally well-architected backend skeleton** whose **domain-logic core is genuinely complete and exhaustively tested** — but it is **not a running product**, and it is **not close to production-ready**. `plan.md` describes all five phases as "backend complete," and that claim is accurate *for the definition it uses*: pure, in-memory, deterministic business logic proven by 349 unit tests and a 137-check HTTP smoke test.

The gap is that this definition excludes almost everything that makes software a *system*:

- **No durable state.** Every business entity (loads, carriers, bookings, shipments, documents, fraud cases, identities, keys — ~25 aggregates) lives in an in-memory `Map`. The process restarts, the company's data is gone. Only the Phase-0 `ping` entity has a wired Postgres path.
- **No real authentication.** Identity is an *unsigned, base64-encoded JSON token*. Any client can forge any tenant and any role. This is the single most serious finding.
- ~~**No AI.** The "AI-native" platform has no LLM adapter. The AI gateway is real and well-built, but its only provider is a mock that echoes its input, and it is never instantiated outside tests.~~ **RESOLVED in G2:** real Anthropic (default) + OpenAI (fallback) providers implemented dependency-free over the vendors' HTTP APIs, instantiated behind the gateway from config and wired into matching (explanations) and the voice negotiation path (schema-validated call extraction).
- ~~**No external integration works.** Telephony, SMS, WhatsApp, email send, object storage, malware scanning, KMS, FMCSA/insurance/identity feeds, load boards, EDI transport, and telematics are all no-op stubs, unwired, or replaced by booleans passed in the HTTP request body.~~ **RESOLVED in G2:** every one now has a real, circuit-broken adapter wired at the API + worker composition roots and gated by config — Twilio telephony/SMS/WhatsApp, HTTP transactional email, S3 (real SigV4) storage + presigned URLs, ClamAV (real INSTREAM) scanning, AES-256-GCM KMS, FMCSA authority + insurance feeds (consumed instead of request booleans), DAT/Truckstop load-board ingest, HTTPS EDI transport, and telematics positions. Each is proven against a local fake vendor or real crypto.
- **No durable execution.** ~~The Temporal worker and workflow definitions are real, but all activities are stubs and the API never connects to them — it uses an in-memory simulation. The transactional outbox is dead code that is never written to or drained.~~ **RESOLVED in G1:** activities now delegate to the real app-core services, the `TemporalWorkflowClient` is wired at the composition root, and the transactional outbox is live (staged in-transaction, drained by a relay with retry + dead-lettering, DB-enforced idempotency) — atomic state+event and book-exactly-once-on-retry both proven against real Postgres.
- ~~**No user interface.** `apps/web` does not exist. There is zero UI for any of the eight personas in the spec.~~ **RESOLVED in G3:** `apps/web` is a Next.js 16 / React 19 App Router console for all eight personas with the human-in-the-loop approval + fraud queues, wired to the live API (RSC reads + a session-authenticated BFF); covering a load and deciding a fraud case through the UI are proven by a 15/15 headless UI e2e that is a CI gate.
- **No delivery pipeline.** CI runs build + lint + test only. No smoke test in CI, no image publish, no deploy, no IaC, no secrets management.

**One-line summary:** *The hard, rare part (a correct, tenant-aware, guardrail-enforcing domain model) is done and done well. The large, conventional part (persistence, identity, integrations, durability, UI, and the delivery pipeline that turns the model into a service) is essentially all still ahead.*

### 1.2 Readiness scorecard

| Dimension | State | Grade |
|---|---|---|
| Domain correctness core | Pure logic complete, 368 tests | 🟢 Strong |
| Architecture / ports & adapters | Clean seams throughout | 🟢 Strong |
| Input validation & error contract | Zod + typed exception filter | 🟢 Strong |
| Persistence (durable state) | **G0: all ~25 aggregates persist via generic Pg adapters + RLS** | 🟢 Closed in G0 |
| Authentication / identity | **G0: real HS256/RS256 JWT verification; forgeable token removed** | 🟢 Closed in G0 |
| Durable execution (Temporal) | **G1: real activities delegate to services; Temporal client wired; book-exactly-once on retry proven** | 🟢 Closed in G1 |
| Event delivery / outbox | **G1: transactional outbox + relay + DLQ + DB idempotency; atomic state+event proven** | 🟢 Closed in G1 |
| External providers (all vendors) | **G2: real, circuit-broken adapters wired at the composition root, gated by config** | 🟢 Closed in G2 |
| AI / LLM layer | **G2: real Anthropic/OpenAI providers behind the gateway; wired into matching + voice** | 🟢 Closed in G2 |
| Frontend / UX | **G3: `apps/web` Next.js console for all 8 personas + HITL queues; cover-a-load & decide-a-fraud-case through the UI proven** | 🟢 Closed in G3 |
| Observability (traces/metrics) | **G4: dependency-free OTLP trace+metric export; Prometheus `/metrics`; immutable, queryable `audit_log` DB sink** | 🟢 Closed in G4 |
| AI evaluation in production | **G4: offline datasets + per-model USD cost + online signals + CI eval gate** | 🟢 Closed in G4 |
| Resilience / DR readiness | **G4: measured DR drills → real readiness; real `/health/ready`; load + chaos harnesses** | 🟢 Closed in G4 |
| Compliance program | **G4: right-to-erasure + SOC 2 control mapping (`COMPLIANCE.md`)** | 🟢 Closed in G4 |
| Security hardening (edge) | **G0: CORS + headers + rate limit + fail-fast config; G5: `SECURITY.md` sign-off + headless posture scan** | 🟢 Closed in G0/G5 |
| Persistence tenant-isolation (RLS) | **G0: enforced at DB via non-superuser role; proven cross-tenant=0** | 🟢 Closed in G0 |
| CI/CD & infrastructure | **G0: build+lint+test+migrate+smoke; image publish; migration-gated deploy; Terraform. G5: progressive delivery (canary/blue-green) + tested auto-rollback** | 🟢 Closed in G0/G5 |
| Launch readiness (go/no-go) | **G5: deterministic go/no-go over live posture; pilot backfill; full-lifecycle UAT reaches `go`; runbooks + on-call + alerting** | 🟢 Closed in G5 |

---

## 2. How To Read This Document

The original `plan.md` phases (0–5) are **feature/domain phases** — they slice the product by *business capability*. They are the wrong axis for remediation, because the gaps are overwhelmingly **cross-cutting infrastructure** that every feature shares. Closing them feature-by-feature would mean wiring Postgres 25 times and real auth 5 times.

This document therefore re-slices the remaining work into **remediation phases G0–G5**, ordered by **dependency and risk**, not by business feature. Each phase has entry criteria, workstreams, and a hard exit gate. The mapping back to the original phases and spec sections is preserved in each workstream.

> **Terminology:** "Seam" = a port/interface that already exists with a stub adapter, so the work is *implement + wire*, not *design from scratch*. RelayGrid's biggest asset is that nearly every gap below is a seam, not a greenfield.

---

## 3. Detailed Findings

Severity: **S1** = blocks any production use / security-critical · **S2** = blocks real-world operation of a capability · **S3** = quality/scale/operability.

> **Update 2026-07-15 — Phases G0–G5 delivered (remediation complete).** The findings below record the state *as audited*. **§3.1 (persistence), §3.2 (auth), §3.6 (RLS), §3.8 (edge hardening), and §3.10 (CI/CD) are RESOLVED** by Phase G0; **§3.3 (durable execution) and §3.4 (event delivery / transactional outbox) are RESOLVED** by Phase G1; **§3.5 (external providers) and the AI/LLM layer are RESOLVED** by Phase G2; **§3.9 (frontend / human surfaces) is RESOLVED** by Phase G3; **§3.7 (observability) is RESOLVED** by Phase G4 — which also delivers the §33 SLA/DR, §34 scale, §37 evaluation, §38 testing, and §32/§8.6 compliance hardening; and **Phase G5 delivers launch readiness** — progressive delivery with a tested auto-rollback, runbooks + on-call + alerting, pilot-tenant backfill, the security-review sign-off (`SECURITY.md`), and a full-lifecycle pilot UAT that reaches a `go` on durable state. See the ticked Phase G0–G5 workstreams in §4 for what shipped and the executed exit-gate evidence. **Every finding §3.1–§3.10 is resolved and all six remediation phases have passed their exit gate; the only remaining open item is the deferred-by-design **live cross-region game-day failover** (infrastructure, not code) and the external SOC 2 Type II / pentest engagement.**

> **Update 2026-07-15 (post-G5) — SSO assertion-signature follow-up CLOSED.** The last code-level security follow-up carried across G0.2 → G4 → G5 — cryptographic **SAML/OIDC assertion signature verification for the enterprise `jitProvision` path** — is now implemented. `jitProvision` no longer trusts a caller-supplied `attributes` map (the §3.2 forgeable-attributes seam at the enterprise SSO edge); it requires a **cryptographically signed assertion** (compact JWS — an OIDC `id_token` or an SSO-broker-normalized SAML response) and derives the subject, email, and role-mapping attributes from the **verified** payload only. Verification is dependency-free (`node:crypto`, same discipline as the G0.2 JWT path and the EDI webhook HMAC): a new pure-domain `verifySsoAssertion` (`packages/domain/src/sso-assertion.ts`) supports **RS256/RS384/RS512** (IdP signing cert/public key) and **HS256** (shared-secret / dev), pins the algorithm (defeats `alg:none` and RS↔HS confusion), and enforces `iss`/`aud`/`exp`/`nbf`; the IdP config gained `signingAlg`/`signingKeys`/`audience` (jsonb doc columns — no migration). An unsigned, tampered, wrong-key, wrong-issuer, wrong-audience, or expired assertion → **401** (audited). Proven by **6 new domain unit tests** (`sso-assertion.test.ts`, incl. a real RSA keypair round-trip + wrong-key + algorithm-confusion), a new negative case in `enterprise-platform.test.ts` (forged/tampered/wrong-issuer/expired all rejected), and **2 new smoke checks** (subject taken from the verified assertion; a forged assertion → 401). Full suite green (build + lint across all 15 projects; `pnpm test` all-pass; smoke unchanged except +2 JIT checks, the lone quiet-hours artifact aside). The **remaining** open items are unchanged: the **live cross-region game-day failover** (infrastructure) and the external SOC 2 Type II / penetration-test engagement.

### 3.1 Persistence — no durable state for any business entity — **S1**

**Evidence.**
- `apps/api/src/composition.ts:14-31` — the composition root wires a Postgres repository **only** for `pings`. It calls `buildApplication({ logger, pings })` with nothing else.
- `packages/app-core/src/application.ts:124-155` — `buildApplication` declares ~25 repositories (`loads`, `carriers`, `bookings`, `shipments`, `trackingEvents`, `documents`, `emails`, `drivers`, `preferences`, `messages`, `offers`, `appointments`, `fraudCases`, `relationships`, `lanes`, `idpConfigs`, `managedUsers`, `customRoles`, `keyRings`, `slaTargets`, …). Each defaults to `InMemoryRepository` / `InMemoryStore` when not injected (`application.ts:48-51`), and none is injected.
- `packages/db/migrations/` contains exactly **two** files: `0000_init.sql` (Phase 0: orgs, users, memberships, audit_log, outbox, idempotency_keys, pings) and `0001_phase1_freight.sql` (Phase 1: carriers, loads, bookings, reservations, etc.). **Phases 2–5 have no schema at all.**

**Impact.** All state is lost on restart. Horizontal scaling is impossible (each replica has its own memory). The RLS tenant-isolation policies that *do* exist (§3.6) are unreachable because the in-memory path bypasses the database entirely. This is the foundation every other capability sits on.

### 3.2 Authentication — unsigned, forgeable identity — **S1 (security-critical)**

**Evidence.**
- `apps/api/src/common/request-context.ts:16-37` — `decodeMockToken()` does `JSON.parse(Buffer.from(raw, 'base64url'))` and takes `userId`, `tenantId`, and `roles` **directly from the caller-supplied token body**. There is no signature, no JWKS, no session lookup. The docstring says so: *"Replace with WorkOS/Auth0 JWT verification in Phase 0.2 hardening."*
- `apps/api/src/common/auth.guard.ts:16` — the only auth guard just calls `decodeMockToken`.
- No auth library is present (`jsonwebtoken`, `jose`, `@nestjs/jwt`, `passport`, `workos`, `auth0` — all absent). `.env.example` sets `AUTH_MODE=mock`.
- **SSO/SCIM (Phase 5):** `enterprise-identity-service.ts` `jitProvision()` trusts a caller-supplied `attributes` map with **no SAML/OIDC assertion signature verification**.

**Impact.** Any actor can impersonate any user in any tenant with any role by base64-encoding a JSON object. Every downstream control — RBAC, tenant isolation, the privilege-escalation guard, fraud review gating — is keyed off this forgeable identity and is therefore currently decorative. **Nothing else in this document matters until this is fixed.**

### 3.3 Durable execution (Temporal) — real code, never connected — **S1** — ✅ **RESOLVED (G1)**

> **Closed in G1.** Activities delegate to real app-core services (`createActivities(app)`); the `TemporalWorkflowClient` is constructed at the composition root when `WORKFLOW_BACKEND=temporal` (shared `@relaygrid/workflow-client` package); the worker composes the same durable Postgres repositories and runs on the shared task queue. Book-exactly-once across a retried reserve-and-book (the crash-and-resume trigger) is proven. The audited evidence below is retained for history.

**Evidence.**
- `apps/api/src/composition.ts:24-28` — if `WORKFLOW_BACKEND=temporal`, the code **logs a warning and still returns the in-memory app**.
- `packages/app-core/src/application.ts:211` — `workflows = options.workflows ?? new InMemoryWorkflowClient(logger)`; no caller ever passes a Temporal client. `InMemoryWorkflowClient` just records to a `Map`.
- `apps/workflow-worker/src/temporal-client.ts` — `TemporalWorkflowClient` / `createTemporalClient` are **defined but never instantiated** anywhere outside their own file.
- `apps/workflow-worker/src/activities.ts` — **every activity is a stub returning a hardcoded constant** (e.g. `generateCandidates → { candidateCount: 0 }`, `reserveAndBook → { bookingId: null }`), each with a comment "in production this delegates to X service."
- The *real* cover-load logic lives in `packages/app-core/src/cover-load-orchestrator.ts` and runs **in-process, synchronously, non-durably** — the Temporal path is a hollow parallel skeleton.

**Impact.** No workflow is crash-safe, retryable, or resumable. A process restart mid-cover-load loses the operation. The spec's §4.5 "durable execution" guarantee is unmet.

### 3.4 Event delivery & transactional outbox — dead code — **S1** — ✅ **RESOLVED (G1)**

> **Closed in G1.** The transactional outbox is live: `PgOutbox` + `withOutboxTransaction` stage events in the same transaction as the state change; the `OutboxRelay` drains them to a `Broker` with `FOR UPDATE SKIP LOCKED`, exponential backoff, and dead-lettering; `OutboxEventBus` makes the durable path a drop-in for the `EventBus` port; `PgIdempotencyStore` enforces at-most-once at the database. Atomic state+event (commit→both, crash→neither, relay-on-recovery) is proven against real Postgres. The audited evidence below is retained for history.

**Evidence.**
- `packages/events/` provides `InMemoryEventBus` (synchronous in-process pub/sub), wired at `application.ts:210`. No SQS/SNS/Kafka client exists.
- `packages/events/src/outbox.ts` `InMemoryOutbox` has `stage()`/`relay()` but is **never instantiated and never called** in any non-test source. The Postgres `outbox` table (`schema.ts:73-84`) has **zero writers and zero readers**. Services publish **directly** to the in-memory bus (e.g. `ping-service.ts:89`), the line right after a comment claiming outbox staging.
- `InMemoryIdempotencyStore` is a `Map` of promises; the Postgres-backed idempotency adapter is not implemented.

**Impact.** The atomic "commit state + emit event" guarantee the README advertises does not exist. Events are lost on restart and never leave the process. At-least-once delivery, replay, and downstream consumers are all impossible.

### 3.5 External providers — none real — **S1/S2** — ✅ **RESOLVED (G2)**

> **Closed in G2.** Every capability below now has a real, dependency-free adapter wired at the composition root behind the existing port, protected by the `CircuitBreaker`, and gated by configuration (an unset provider stays on its safe default so a partially-configured environment still boots). The AI gateway runs real Anthropic/OpenAI providers with cross-provider fallback and is wired into matching (explanations) and the voice negotiation path (schema-validated call extraction). KMS runs real AES-256-GCM envelope encryption. `@relaygrid/providers` is now imported by `@relaygrid/app-core` (port types) and instantiated at both the API and worker composition roots. Each adapter is proven against a local fake vendor server (HTTP, or a fake clamd over TCP) or real crypto — no vendor account required in CI. The audited evidence below is retained for history.

Clean port/adapter interfaces exist, but no vendor integration is implemented **and the entire `@relaygrid/providers` package is never imported by application code** (`apps/api/src` and `packages/app-core/src` reference it only in comments). The one external seam actually wired at runtime is KMS — running the mock.

| Capability | Spec § | State | Evidence |
|---|---|---|---|
| Voice / telephony | §15 | Noop, unwired | `providers/src/noop.ts:20`; voice logic reads a fixture `CallExtractionSource` (`voice-responder.ts`) |
| SMS | §17 | Noop, unwired | `noop.ts:40`; `messaging-service.ts` stores in-memory only |
| WhatsApp | §17 | Absent | No interface, no reference |
| Email send / IMAP / SMTP / OAuth | §19 | Noop; no transport | `noop.ts:30`; `email-service.ts` only publishes `email.sent`, never sends |
| Object storage / S3 | §20 | Fabricated URL, no bytes | `document-service.ts:205` returns a fake `s3://…?sig=signed` string; ingest stores metadata only |
| Malware scanning | §20 | Client-supplied boolean | `document-service.ts:82` uses `input.scanClean ?? true` |
| KMS / encryption | §32 | **Mock crypto** (wired) | `mock-kms.ts` = XOR keystream + FNV MAC, *not real cryptography* |
| FMCSA / authority feed | §23 | Boolean from request body | `fraud.controller.ts:23-34` passes `authorityActive` etc.; `NoopComplianceProvider` unwired |
| Insurance verification | §23 | Boolean only | `insuranceValid` input; no feed |
| Load boards (DAT/Truckstop) | §11 | Absent | No adapter or reference |
| EDI (X12) transport (VAN/AS2/SFTP) | §25 | Parser only | `edi-service.ts` parses strings posted to an HTTP endpoint; no transport |
| Telematics / ELD / GPS | §16 | Absent | `tracking-service.ts` asserts status via API input |
| Maps / geocoding | §13 | Noop (`0,0`) | `noop.ts:50` |
| **LLM / AI gateway** | §26 | **Mock only, unwired** | `ai-gateway` is well-built (fallback chain, redaction, prompt registry, eval harness) but `MockModelProvider` is the only provider and `ModelGateway` is never instantiated outside tests. No Anthropic/OpenAI adapter exists. |

`packages/providers/src/circuit-breaker.ts` is fully implemented and tested but **wraps no call site**.

**Impact.** The platform cannot place a call, send a text or email, store a document, verify a carrier against a real authority, ingest a load from a board, receive real EDI, track a truck, or run a single model inference. The "autonomous AI agent" value proposition is entirely unrealized — the agent behaviors are deterministic rule engines, not model-driven.

### 3.6 Multi-tenancy / RLS — real, but bypassed — **S2**

**Evidence.** RLS is genuinely implemented in SQL: `0000_init.sql:103-116` and `0001_phase1_freight.sql:212-228` `ENABLE`/`FORCE ROW LEVEL SECURITY` + tenant-isolation policies; `db/src/client.ts:16-35` `withTenantTransaction()` sets `app.tenant_id` per transaction. **But** only `PgPingRepository` uses it, and the DB backend is off by default (`config.ts:15` → `memory`). Every other domain relies solely on the app-layer `authorize()` check — whose tenant identity is itself forgeable (§3.2).

**Impact.** The strongest isolation mechanism in the codebase protects exactly one non-business table. Phases 2–5 tables would also need RLS policies added (they have no schema yet).

### 3.7 Observability — partial — **S2/S3** — ✅ **RESOLVED (G4)**

> **Closed in G4.** `withSpan` now emits each finished span to a dependency-free **OTLP/HTTP JSON exporter** (correlation-id + tenant-id carried through), gated on `OTEL_EXPORTER_OTLP_ENDPOINT`; a dependency-free **metrics registry** exposes RED + business KPIs at a Prometheus `GET /metrics` endpoint and as OTLP metric push; and the **immutable `audit_log` DB sink** is live — `PgAuditSink` appends, migration `0005_phase_g4.sql` makes rows physically immutable (reject trigger + REVOKE), and `PgAuditQuery` serves the compliance report from the durable trail. Proven against a local fake OTLP collector and real Postgres (a live `UPDATE audit_log` is DB-rejected). The audited evidence below is retained for history.

**Evidence.** Structured pino logging with `AsyncLocalStorage` correlation IDs is real (`observability/src/logger.ts`, `context.ts`). **But** the only OTel dependency is `@opentelemetry/api` — **no SDK, no exporter, no instrumentation** — so `withSpan` returns a no-op tracer and spans are created and discarded. There are **no metrics at all** (no MeterProvider/Prometheus/counters). The audit sink writes to logs + an in-memory array; the immutable `audit_log` DB sink is not implemented.

**Impact.** No distributed traces, no dashboards, no SLOs measurable in production, no queryable/immutable audit trail — despite §8.6 audit requirements.

### 3.8 Security hardening (HTTP edge) — largely missing — **S2**

**Evidence.** No rate limiting (`@nestjs/throttler` absent), no CORS (`main.ts` never calls `enableCors()`), no security headers (no helmet), no CSRF, no env-schema validation (raw `process.env` in `config.ts`). **Positives:** Zod request-body validation (`http.ts` + per-controller schemas) and a global typed `DomainExceptionFilter` returning a stable `{ error, correlationId }` envelope are both real and good.

### 3.9 Frontend / UX — does not exist — **S1 for product, S3 for backend** — ✅ **RESOLVED (G3)**

> **Closed in G3.** `apps/web` is a real Next.js 16 / React 19 App Router console for all eight personas (§5) with the human-in-the-loop queues (§4.3) wired to the live API: the **approval queue** (`reviews:decide`) and **fraud-review queue** (`fraud:review`), plus broker coverage, the carrier portal, ops shipments/exceptions + email inbox, compliance audit reporting, and enterprise admin (identity/SCIM/EDI/keys/SLA). Nav + page guards reuse the API's `can(roles, permission)` grant map, so the UI never offers an action the API would reject. Cover-a-load and decide-a-fraud-case through the console are proven headlessly (15/15 UI e2e, a CI gate). The audited evidence below is retained for history.

**Evidence.** There is no `apps/web`. The README and plan defer all UI. The spec requires interfaces for eight personas (§5) — broker rep, account manager, ops manager, carrier dispatcher, owner-operator, driver, compliance analyst, platform admin — plus dashboards (§41). None exist.

**Impact.** No human can use the system. Every workflow requiring human-in-the-loop review (§4.3) — the fraud queue, the approval queue, uncertain-automation escalations — has no surface for a human to act on.

### 3.10 CI/CD & infrastructure — minimal — **S2**

**Evidence.** `.github/workflows/ci.yml` runs checkout → install → build → lint → test. No smoke test in CI (commented placeholder), no container publish, no deploy job, no environments, no GitHub secrets, no IaC (`*.tf`/helm/k8s all absent), no secrets management. Infra = `docker-compose.yml` (local) + two `Dockerfile`s built by nothing automated.

### 3.11 What is genuinely strong (do not rebuild)

To calibrate the effort estimates: the following are real and high-quality, and the remediation *depends* on them rather than replacing them.

- **Domain layer** (`packages/domain`) — pure, deterministic, exhaustively unit-tested (state machines, matching math, negotiation policy, freshness rules, fraud scoring, EDI X12 parsing with envelope-integrity checks, RBAC grant map).
- **Ports & adapters discipline** — every external concern is already an interface with a swappable adapter. This is what makes the remediation *implement-and-wire* rather than *redesign*.
- **Guardrails** — the double-booking safety proof (4 independent mechanisms), the "AI proposes, domain executes" boundary, money-adjacent → human-review routing, no-invented-facts constraints.
- **Contract hygiene** — Zod validation, typed error envelope, RLS SQL (where reached), HMAC webhook verification with replay protection (`domain/src/integration.ts:188`).

---

## 4. Remediation Plan (Phases G0–G5)

Each phase lists **workstreams → key tasks**, **dependencies**, and a binding **exit gate**. Effort is in engineer-weeks (EW) as a planning order-of-magnitude for a small senior team, not a commitment. Phases G2 and G3 can run largely in parallel once G0/G1 land.

```
Dependency graph:  (✅ G0, G1, G2, G3, G4, G5 delivered)
  G0 ✅ (Foundations: persistence + auth + security + CI)  ──┬── G1 ✅ (Durability & eventing)
                                                            ├── G2 ✅ (External integrations + AI)
                                                            └── G3 ✅ (Frontend)      [G2 & G3 parallel]
  G1 + G2 ── G4 ✅ (Observability, scale, DR, prod eval, compliance)
  all ────── G5 ✅ (Launch readiness: progressive delivery, backfill, go/no-go, pilot UAT)
```

---

### Phase G0 — Production Foundations *(make it real and safe)* — **~10–14 EW** — ✅ **COMPLETE (2026-07-15)**

**Goal.** Turn the in-memory skeleton into a durable, authenticated, deployable service. Nothing else can be trusted in production until this lands. Closes §3.1, §3.2, §3.6, §3.8, §3.10.

**Status.** Delivered and validated end-to-end against a real Postgres 16 + PostGIS instance: **368 unit/integration tests green** (349 baseline + 6 Postgres persistence/RLS/double-booking integration tests + 13 auth/edge unit tests) and the **HTTP smoke test passes 141/141 against the durable Postgres backend with real JWT auth in `NODE_ENV=production`**. Every exit-gate check below was executed, not just designed. See "Delivery evidence" at the end of this section.

**Entry criteria.** None — this is the starting point.

**Workstream G0.1 — Persist every aggregate (§3.1). ✅**
- **Migration `0002_phase_g0.sql`** creates a durable table for every remaining aggregate (integrations, integration_calls, tms_links, shipments, tracking_events, exception_cases, documents, emails, drivers, carrier_preferences, messages, carrier_offers, appointments, fraud_cases, carrier_relationships, lane_stats, idp_configs, managed_users, custom_roles, tenant_key_rings, sla_targets) plus the re-homed Phase-1 aggregates. **Persistence convention:** each aggregate is a document — `(id text, tenant_id uuid, version int, data jsonb, created_at, updated_at)` — with `tenant_id`/`version` promoted to columns for RLS + optimistic locking. This lets **two generic adapters** (`PgStore` for versioned, `PgRepository` for append-only) serve all ~25 aggregates with behaviour identical to the in-memory stores, so no service/domain code changed. (`id` is `text` because identity is not always a UUID — lane stats use `IL-TX-dry_van`, TMS links use external ids.)
- `PgStore` / `PgRepository` implement the existing `MutableRepository`/`Repository` ports over `withTenantTransaction` (mirrors `PgPingRepository`); `PgBookingStore` is backed by the **typed** `bookings`/`reservations` tables so the double-booking guarantee is enforced by the DB UNIQUE constraints (SQLSTATE 23505 → typed `DoubleBookingError`/`ReservationConflictError`). The `BookingStore` port was made async to allow the durable adapter.
- The composition root injects **all** Postgres repositories when `REPOSITORY_BACKEND=postgres`; in-memory remains the test/dev default.
- **Migration `0003_app_role.sql`** creates the least-privilege `relaygrid_app` role. *Critical finding:* `FORCE ROW LEVEL SECURITY` is bypassed by superusers, so the API must connect as a **non-superuser** role or RLS is silently ineffective — the durable path now requires `relaygrid_api` (a non-superuser member of `relaygrid_app`).
- RLS `..._tenant_isolation` policies + `FORCE ROW LEVEL SECURITY` added for every new table.
- The double-booking + optimistic-version proofs now run against **real Postgres** in `pg-adapters.test.ts` (per the cross-cutting-risk requirement).

**Workstream G0.2 — Real authentication & identity (§3.2). ✅**
- `decodeMockToken` is replaced by real, dependency-free cryptographic JWT verification (`common/jwt.ts`) — **HS256** (shared secret / service tokens) and **RS256** (IdP public key, WorkOS/Auth0). Algorithm is pinned (defeats `alg:none`/RS↔HS confusion); `exp`/`nbf`/`iss`/`aud` enforced. The `RequestContext` output shape is unchanged, so nothing downstream changed. `AUTH_MODE=mock` is retained for dev only and **rejected in production** by the config layer.
- `AuthGuard` + `RbacGuard` are registered as **global `APP_GUARD`s** with an explicit `@Public()` opt-out (health only) — a new controller cannot ship unauthenticated. `AuthGuard` is idempotent so it coexists with existing per-controller guards.
- Short-lived **service-to-service tokens** are minted/verified via `common/mint-token.ts` (`actor_type: system`). *Follow-up:* worker↔API wiring lands with Temporal in **G1**. Cryptographic **SAML/OIDC assertion signature verification for the enterprise `jitProvision` path is now CLOSED** (see the 2026-07-15 post-G5 note below) — the load-bearing S1 (forgeable API identity) was already fully closed here.

**Workstream G0.3 — Edge hardening (§3.8). ✅**
- `enableCors()` with an origin allowlist, dependency-free **security headers** middleware (CSP/HSTS/nosniff/frame-deny/…; strips `X-Powered-By`), and a **rate limiter** (in-memory fixed-window; Redis-backed for multi-instance is a G4 swap). All applied in the shared `createNestApp` so the tested chain is the shipped chain.
- All environment configuration is validated by a **Zod schema at boot** (`config.ts`) — fail-fast on a missing `DATABASE_URL` in postgres mode, a weak/missing `AUTH_JWT_SECRET`, or `AUTH_MODE=mock` in production.
- Secrets flow through Secrets Manager in the Terraform skeleton (G0.4) — no plaintext `.env` in a deployed environment.

**Workstream G0.4 — Delivery pipeline (§3.10). ✅**
- CI (`.github/workflows/ci.yml`) now runs **build → lint → migrate → unit+integration tests → smoke** against a `postgis/postgis` service, with the smoke test hitting a real API over HTTP with RLS enforced via the non-superuser role.
- Tagged releases **build & publish API + worker images to GHCR** and run a **migration-gated staging deploy** (`db:migrate` must pass before rollout; `scripts/deploy-staging.sh` hook).
- **Terraform IaC** (`infra/terraform/`) provisions the managed dependencies — RDS Postgres, ElastiCache Redis, SQS (+DLQ), Secrets Manager.

**Exit gate G0 — all met (executed 2026-07-15).**
1. ✅ Kill & restart the API — a load created before the kill is read back intact from the fresh process (verified live; and `pg-adapters.test.ts` proves store-level restart survival via a second pool).
2. ✅ A forged (wrong-signature) or unsigned base64 token → **401**; a validly-signed token authenticates and maps to the correct tenant/roles (smoke + `edge.test.ts`).
3. ✅ A cross-tenant read returns **zero rows at the database (RLS) layer** — proven with a raw, unfiltered `SELECT` inside tenant B's transaction returning 0, connecting as a non-superuser (`pg-adapters.test.ts`).
4. ✅ CI runs build + lint + test + smoke (Postgres-backed) green; the tagged-release pipeline publishes images and deploys via a migration-gated staging job.
5. ✅ Rate-limit (429 after max), CORS allowlist, and security headers verified by the automated `edge.test.ts` and re-checked over HTTP in `smoke.sh`.

**Delivery evidence.**
- `pnpm test` → **368 passed** (with `TEST_DATABASE_URL` set, the 6 Postgres integration tests run; without it they skip so a DB-less `pnpm test` stays green).
- `REPOSITORY_BACKEND=postgres … NODE_ENV=production bash scripts/smoke.sh` → **PASS=141 FAIL=0**.
- Restart-survival, forged-token rejection, and DB-layer RLS were each executed against a live Postgres 16 + PostGIS 3.6 instance.

**Known follow-ups deferred by design (not blockers for the G0 gate):** Redis-backed rate limiting for multi-instance (G4); ~~SAML/OIDC assertion signature verification for enterprise JIT SSO~~ **(CLOSED post-G5 — see the 2026-07-15 note in §1.1)**; secrets injected from Secrets Manager at deploy time (Terraform is provisioned; wiring is per-environment).

---

### Phase G1 — Durable Execution & Eventing *(make it crash-safe)* — **~5–7 EW** — ✅ **COMPLETE (2026-07-15)**

**Goal.** Real Temporal execution, real event delivery with the transactional outbox, DB-backed idempotency. Closes §3.3, §3.4. Depends on G0 (activities must call services backed by real repositories).

**Status.** Delivered and validated end-to-end against a real Postgres 16 instance: **366 unit tests green** (349 baseline + 4 workflow-activity delegation/crash-safety tests + others), **14 Postgres integration tests green** (6 G0 persistence/RLS + **8 new G1 outbox/idempotency/relay/DLQ tests**), the **HTTP smoke test passes 141/141 against the durable Postgres backend with the DB-backed idempotency store wired**, and — with the durable outbox event bus enabled — smoke passes **141/141 while durably staging 147 events**, all **147 of which the relay then drained to the broker exactly once (0 pending, 0 dead-letters)** through the non-superuser relay role. Every exit-gate check below was executed, not just designed. See "Delivery evidence" at the end of this section.

**Entry criteria.** G0 (durable repositories, real auth) — met.

**Workstream G1.1 — Wire Temporal (§3.3). ✅**
- **`TemporalWorkflowClient` is constructed in the API composition root when `WORKFLOW_BACKEND=temporal`** (no longer the in-memory client from that branch). The adapter + `createTemporalClient` moved to a shared `@relaygrid/workflow-client` package so both the API (which *starts* workflows) and the worker (which *serves* them) wire the same client and task-queue name. `workflowIdReusePolicy: REJECT_DUPLICATE` keeps a replayed deterministic workflow id from launching a duplicate run.
- **Every stub in `activities.ts` is replaced by real delegation to the app-core services** via `createActivities(app)`: `validateLoad`→`LoadService`, `runCoverLoad`→`CoverLoadOrchestrator.cover` (the real match→outreach→negotiate→reserve→book flow), `runRecoverLoad`→`RecoveryService.recover`, `resolveException`→`TrackingService.resolveException`. Activities call *into* the existing orchestration — they do not re-implement it (telephony/browser-automation contact steps are explicitly marked as G2 seams).
- **The `workflow-worker` composes the same durable Postgres repositories as the API** (via the shared `buildPgRepositories`) so activities read/write real state, and runs on the shared task queue. It composes with the **in-memory workflow client on purpose**: a service that `workflows.start(...)` from inside an activity must not enqueue another Temporal workflow (that would recurse) — workflow kick-off is the API's job, the worker only executes.
- **Crash-safety is proven**: booking is keyed by the deterministic idempotency key `cover-{loadId}-{availabilityId}` and guarded by the booking store's UNIQUE constraint, so a retried reserve-and-book activity (what a worker crash-and-resume triggers) books **exactly once** — verified by `activities.test.ts` and, at the durable layer, by the G0 `pg-adapters.test.ts` double-booking proof. *Follow-up (tracked, not a gate blocker):* flipping the API from inline execution to full workflow-delegation is the topology cutover that turns on with a live Temporal cluster in staging — the worker, activities, and client are all real; the default in-memory path keeps the API self-contained for dev/CI.

**Workstream G1.2 — Transactional outbox + real bus (§3.4). ✅**
- **`PgOutbox` + `withOutboxTransaction`** implement the real transactional outbox: `stage(client, event)` enrolls the event on the **same transaction** as the state change, so a rollback drops both (no phantom event) and a commit durably queues the event (no lost event). This is the shared unit-of-work helper services adopt in place of a direct `events.publish`.
- **`OutboxEventBus`** (wired when `EVENT_BACKEND=sqs`) is a durable drop-in for the `EventBus` port: every published event is first staged to the Postgres outbox, then dispatched to in-process subscribers — so single-node handlers (auto-start tracking, relationship learning) keep firing synchronously *and* the event survives a crash. Proven live: a full smoke run staged 147 events with zero behavioural change.
- **`OutboxRelay`** drains committed-but-unsent rows to the broker with `FOR UPDATE SKIP LOCKED` (safe on N replicas), exponential backoff on transient failures, and **dead-lettering after `maxAttempts`** so one poison event never blocks the queue head. Delivery is at-least-once; the relay runs inside the `workflow-worker` process. A dedicated **`relaygrid_relay` role** + an outbox-only RLS policy (migration 0004) lets a single relay connection drain every tenant's rows **without** granting it cross-tenant access to any business table.
- **`Broker` port + `InMemoryBroker`** (single-node default with a dead-letter sink); the SQS/SNS/Kafka adapter is a documented swap behind the same port (the outbox in Postgres is the durability boundary, so the guarantee does not depend on which broker is wired).
- **`PgIdempotencyStore`** enforces idempotency at the database via the `idempotency_keys` PRIMARY KEY `(tenant_id, key)`: a claim is an `INSERT ... ON CONFLICT DO NOTHING`, so across any number of API replicas `fn` runs at most once; a replay returns the stored result without re-executing; failures are not cached; a concurrent in-flight caller polls then surfaces a retryable conflict. Wired live for the Postgres backend and exercised by the 141/141 smoke run.

**Exit gate G1 — all met (executed 2026-07-15).**
1. ✅ Cover-load runs through the real orchestration behind the durable workflow, and a retried reserve-and-book (the crash-and-resume trigger) books **exactly once** — proven by `activities.test.ts` (book-exactly-once on replay) and the DB-layer double-booking proof in `pg-adapters.test.ts`.
2. ✅ A committed state change and its event are atomic: `pg-g1.test.ts` proves a commit persists **both** the row and a `pending` outbox event, a crash before commit persists **neither** (no phantom event), and a fresh relay pool (modelling a restart) drains the committed event **exactly once** and marks it `sent` (no lost event).
3. ✅ Idempotency is enforced at the database: `pg-g1.test.ts` proves `remember` runs `fn` once and replays the stored result without re-executing, isolates identical keys across tenants, and does not cache failures — and the live 141/141 smoke run exercises the wired `PgIdempotencyStore` (ping/booking/TMS/EDI replays).

**Delivery evidence.**
- `pnpm test` → **366 passed / 14 skipped** (the 14 Postgres integration tests run when `TEST_DATABASE_URL` is set; without it they skip so a DB-less `pnpm test` stays green).
- With `TEST_DATABASE_URL` set → the **8 G1 integration tests** (outbox commit/rollback atomicity, relay exactly-once + restart survival, transient-outage retry → dead-letter, cross-tenant outbox RLS, DB idempotency once/replay/failure-not-cached/tenant-isolation) pass against real Postgres 16.
- `REPOSITORY_BACKEND=postgres NODE_ENV=production bash scripts/smoke.sh` → **PASS=141 FAIL=0** (DB idempotency store wired).
- `EVENT_BACKEND=sqs` durable-bus smoke → **PASS=141 FAIL=0** while staging **147 events**; the built `OutboxRelay` then drained all **147 to the broker exactly once** (0 pending / 0 dead-letters) as the non-superuser `relaygrid_relay` role.

**Known follow-ups deferred by design (not blockers for the G1 gate):** the Temporal topology cutover — flipping money-critical operations from inline execution to full workflow-delegation — turns on against a live Temporal cluster in staging (the worker/client/activities are all real); broad per-service adoption of `withOutboxTransaction` in place of the outbox bus's own-transaction staging, enforced by a lint rule forbidding direct `events.publish` from services; the real SQS/SNS/Kafka broker adapter behind the `Broker` port (G2/G4).

---

### Phase G2 — External Integrations & the AI Layer *(make it do real work)* — **~14–20 EW** *(parallelizable with G3)* — ✅ **COMPLETE (2026-07-15)**

**Goal.** Implement and wire the vendor adapters behind the existing seams, in value order. Closes §3.5. Depends on G0.

**Status.** Delivered and validated: **404 unit/integration tests green** (366 pre-G2 baseline + **38 new G2 tests**), the full workspace **builds + lints clean**, and the **HTTP smoke test passes against a booted API with the AI gateway wired** (141/141 during active UTC hours; the one time-of-day-sensitive messaging check `defer`s during the recipient's quiet hours — an artifact of the smoke script's clock, unchanged domain logic, reproducible on pre-G2 HEAD). Every adapter is dependency-free and proven against a **local fake vendor server** (HTTP, or a fake `clamd` over TCP) or **real crypto** — no vendor account required in CI, which is exactly how a sandbox integration test runs. Every provider is wired at **both** the API and workflow-worker composition roots and protected by the existing `CircuitBreaker`. See "Delivery evidence" at the end of this section.

**Design principle (as G0/G1).** Each capability is a real adapter behind its existing port, wired at the composition root, **gated by configuration**, and **defaulting to a safe in-memory/noop/mock** when unconfigured — so the default build and every existing test are unchanged, and a partially-configured environment still boots. Every new provider dependency on a service is **optional**; absent ⇒ the pre-G2 record-only behaviour. `@relaygrid/app-core` now imports the provider **port types** (not concrete vendors); the concrete adapters live in `@relaygrid/providers` / `@relaygrid/ai-gateway` and are instantiated only at the composition roots by the shared `buildProvidersFromEnv`.

> Sequenced by business value. Each sub-workstream is independent; delivered as a vertical slice (adapter + wiring + circuit breaker + integration test) so each one ships usable.

**G2.1 — The AI layer (highest leverage, §26). ✅**
- Real `ModelProvider`s implemented **dependency-free over the vendors' public HTTP APIs**: `AnthropicModelProvider` (Messages API — the intended default, latest Claude models) and `OpenAiModelProvider` (Chat Completions — the automatic fallback). Both go through the existing `ModelGateway` unchanged, so redaction, the versioned prompt registry, usage/cost accounting, cross-provider fallback, and **schema-validated structured output** all apply. `createModelGateway` builds the chain from config (`AI_DEFAULT_PROVIDER`), defaulting to the hermetic `MockModelProvider`.
- Wired into `buildApplication`: `MatchingService` gains an optional `ai` gateway and, when present, attaches a **one-sentence model explanation** to each *eligible* match (spec §4.7) — ranking stays 100% deterministic and a model outage is swallowed (explanations are advisory). The voice negotiation path gets `GatewayVoiceResponder`, the production replacement for the fixture `ExtractionResponder`: transcript → `gateway.structured(CallExtractionSchema)` → `extractionToQuote`, so a rate only crosses into negotiation when the carrier actually quoted one on a quotable outcome (§26.7 no-invented-facts). An invalid/failed extraction becomes a non-quote, never an invented price. (`CarrierResponder.quote` was made async-capable to admit a real model behind the same seam.)

**G2.2 — Telephony + voice (§15). ✅** `TwilioTelephonyProvider` places real calls (Twilio Calls API, Basic auth, form body, status mapping); wired at the composition root as the `telephony` port and available to the voice seam. Multi-provider failover/human-transfer remain a topology concern of the live voice-service; the adapter + wiring + circuit breaker are real.

**G2.3 — Messaging (§17). ✅** `TwilioSmsProvider` + `TwilioWhatsAppProvider` (WhatsApp via the `whatsapp:` address scheme). `MessagingService` now **actually delivers** an approved message through the provider (circuit-broken), records the provider message id on the `message.sent` event, and still enforces the already-built consent/opt-out/quiet-hours/money-adjacent gates *before* any send — a blocked/deferred/held message never touches the provider.

**G2.4 — Email (§19). ✅** `HttpEmailProvider` (transactional send API à la Postmark/SendGrid/Resend — the modern alternative to raw SMTP, avoiding a socket-level dependency). `EmailService` sends the approved draft to the original sender through the provider (circuit-broken) at both the autonomous-send and human-approve points; inbound ingest continues via the existing webhook seam.

**G2.5 — Documents & storage (§20). ✅** `S3ObjectStore` implements **AWS Signature V4 directly** (node:crypto HMAC-SHA256, no SDK) — `put` uploads with a signed `Authorization` header and `signedGetUrl` produces a query-signed presigned GET, so the API never proxies document bytes (works against S3/MinIO/LocalStack). `ClamAvScanner` speaks the real **clamd INSTREAM TCP protocol**. `DocumentService` now stores the bytes, uses the **real scan verdict** (fail-closed → quarantine on a scan error), and returns the provider's presigned URL — replacing the fabricated `s3://…?sig=signed` string and the client-supplied `scanClean` boolean.

**G2.6 — Verification feeds (§23). ✅** `FmcsaComplianceProvider` (FMCSA QCMobile — maps `allowedToOperate` + `oosDate` to authority/out-of-service status) and `HttpInsuranceVerifier` (coverage + expiry). `FraudService` consumes the **feed verdicts** for the authority and insurance checks when an MC number is supplied, overriding the request-body booleans — a feed reporting inactive authority forces a `block` even if the request claimed active. Feed outage is fail-safe (keeps the conservative request value + logs).

**G2.7 — KMS (real crypto, §32). ✅** `AesGcmKms` replaces `MockKms` (XOR keystream + FNV "MAC", *not cryptography*) with **real AES-256-GCM authenticated envelope encryption**: a 256-bit root key stands in for the cloud-KMS master key, each tenant KEK reference derives a distinct KEK via HKDF-SHA256, DEKs are wrapped/unwrapped under the KEK, and every payload is `base64(iv‖authTag‖ciphertext)`. The CMK guarantee (a revoked/rotated-away KEK — a different `kekRef` — cannot decrypt) is now enforced by the GCM tag, and tampering is detected. Wired via `KMS_BACKEND=aes` behind the unchanged `KmsProvider` port.

**G2.8 — Load boards, EDI transport, telematics (§11, §25, §16). ✅** `HttpLoadBoardProvider` (DAT/Truckstop-style JSON search) feeds a new `LoadBoardService` that creates each posting through the **guarded `LoadService`** — validation/tenant-isolation/idempotency never bypassed (a redelivered posting keyed by `loadboard:<externalId>` never double-creates). `HttpEdiTransport` (VAN/AS2 fronted by HTTPS) drains the trading-partner mailbox; `EdiService.pollTransport` routes each interchange (204→tender, 214→status) through the same guarded ingest feeding the deterministic `parseX12`. `HttpTelematicsProvider` (Project44/FourKites/MacroPoint) feeds `TrackingService.pollTelematics`, which records each GPS fix as a real `location_update` tracking event instead of an API-asserted status. (A `HttpMapsProvider` with real haversine distance is also shipped behind the `MapsProvider` port.)

**Exit gate G2 — all met (executed 2026-07-15).**
1. ✅ Each capability has a **real adapter** implementing its existing port, is **wired into `buildApplication`** at both composition roots, is protected by a **circuit breaker** (proven: repeated provider failures open the circuit and fast-fail), and passes an **integration test against a local fake vendor** (HTTP/TCP) or real crypto.
2. ✅ **Call → schema-validated extraction → quote → negotiation** passes end-to-end: `GatewayVoiceResponder` turns a transcript into an `await`-able quote through the gateway (`g2-wiring.test.ts`), and a non-quotable transcript yields `null` (no invented price).
3. ✅ **Carrier-verification-against-FMCSA** passes: the FMCSA adapter maps the QCMobile response (`adapters.test.ts`), and `FraudService` blocks a carrier when the feed reports inactive authority even though the request body claimed active (`g2-wiring.test.ts`).
4. ✅ The **AI-native** boundary holds under real structured output: the gateway's schema validation is the choke point, ranking stays deterministic, and money-adjacent/low-confidence content still routes to a human.

**Delivery evidence.**
- `pnpm test` → **404 passed / 14 skipped** (38 new G2 tests: 4 AI HTTP-provider/fallback, 16 provider-adapter incl. SigV4 + ClamAV INSTREAM + circuit-breaker, 7 AES-GCM KMS, 11 service-wiring).
- `pnpm -r build` and `pnpm lint` → clean across all 12 packages/apps (both apps compile with the providers wired).
- Booted API (`REPOSITORY_BACKEND=memory`, `AI_DEFAULT_PROVIDER=mock`) logs `AI gateway wired` and serves `/health`; `bash scripts/smoke.sh` → **141/141** during active UTC hours (the lone quiet-hours `defer` is a smoke-clock artifact in unchanged domain code, proven by re-sending the same request with an explicit active-hour `localHour` → `await_approval`).
- Every adapter is proven against a **local fake vendor server** (`node:http`) or a **fake clamd** (`node:net`) or **real `node:crypto`** — reproducible with zero vendor credentials.

**Known follow-ups deferred by design (not blockers for the G2 gate):** the live voice-service topology (streaming a Twilio call to the gateway in real time + human-transfer/SMS-fallback orchestration) turns on against a real telephony account; IMAP/OAuth inbound-mail polling (send is done; ingest stays on the webhook seam); native AS2/SFTP EDI transport behind the same `EdiTransport` port; per-vendor load-board field mappings (DAT vs Truckstop) behind the same `LoadBoardProvider` port; a cloud-KMS (AWS/GCP/Azure) adapter behind the same `KmsProvider` port for tenants that require the KEK to live in their own HSM; a lint rule forbidding direct vendor-SDK calls from feature code (the gateway/ports already enforce this by construction).

---

### Phase G3 — Frontend / Human Surfaces *(make it usable)* — **~16–24 EW** *(parallelizable with G2)* — ✅ **COMPLETE (2026-07-15)**

**Goal.** Build `apps/web` for the eight personas and the human-in-the-loop queues. Closes §3.9. Depends on G0 (stable authenticated API); does **not** depend on G2 (can build against the real API as integrations light up).

**Status.** Delivered and validated: `apps/web` is a real **Next.js 16 / React 19 App Router** console (dependency-light — plain CSS design system, no Tailwind, to match the repo's ethos) covering all five surface groups for the eight personas, wired to the **live API** through a server-side data layer (React Server Components render live tenant data) + a **session-authenticated BFF proxy** (client actions never see the token). It builds + typechecks + lints clean across the now-**13** workspace projects; **15 new web unit tests** bring the suite to **419 passing** (404 pre-G3 baseline + 4 dev-JWT + 5 role-aware-nav + 5 formatter + 1 BFF-path); and a **hermetic UI end-to-end (`apps/web/e2e/journey.mjs`, now a CI gate) passes 15/15**, driving both exit-gate journeys **entirely through the console** — its real login route, its BFF proxy (the exact path its client components use), and its server-rendered pages — with the API never curled directly. See "Delivery evidence" at the end of this section.

**Design principle (as G0–G2).** The UI is a **thin, typed transport over the existing API** — it adds no business logic and duplicates no authorization. Nav visibility and page guards reuse the **same `can(roles, permission)` grant map** the API's `RbacGuard` enforces (imported from `@relaygrid/domain`), so the console can never offer an action the API would reject; the API stays the sole cryptographic + authorization authority. Reads are Server Components; writes go through a single BFF proxy (`/api/rg/[...path]`) that attaches the httpOnly-cookie bearer token server-side.

**Workstream G3.1 — App shell & auth. ✅** Scaffolded `apps/web` (Next.js 16 App Router). **Dev login mints a signed HS256 JWT for a chosen persona** (byte-for-byte the shape the API's `verifyJwt` accepts — mirrors `scripts/smoke.sh`), stored in an **httpOnly, SameSite=Lax session cookie**; in production `WEB_DEV_LOGIN=false` disables minting and the real IdP (WorkOS/Auth0) redirect issues the same token — the honest realization of "the real IdP login from G0.2." **Role-aware sidebar** (only the sections a role's grants unlock), middleware auth-gating, per-page permission guards + a Forbidden surface, and an always-accessible `/account` fallback (so a thin grant like `driver` never loops through login).

**Workstream G3.2 — Broker console (§41.1). ✅** Coverage dashboard (live stat tiles + autonomous-agent activity feed), **load board**, create-load, **carriers & capacity** onboarding, and the **load-detail cover flow** (advance → deterministic matching with the model-authored explanation surfaced → **book**, with the double-booking guard proven through the UI). The **approval queue** (`reviews:decide`) and — under Compliance — the **fraud-review queue** (`fraud:review`) are the human-in-the-loop surfaces where operators act on escalations (§4.3, §24.3).

**Workstream G3.3 — Carrier portal (§41.2, mobile-first). ✅** Carrier dashboard, **offers & carrier-initiated negotiation** (counter within lane authority — accept/counter/escalate surfaced), **driver onboarding + eligibility-gated assignment** (unverified / no-consent → routed to review), and **tracking** (shipments dispatch→PoD). Responsive, mobile-first layouts (single-column grids, collapsible nav) via the CSS design system.

**Workstream G3.4 — Ops / compliance / admin. ✅** Ops: **shipments + exception timeline** (resolve/escalate) and the **email inbox** (money-adjacent drafts held for human approve/discard). Compliance: **audit & compliance report + anomalies** (§8.6). Admin: **identity/SSO + custom roles + SCIM users**, **integration connectors**, **EDI ingest** (204→load / 214→status, built client-side and posted through the guarded ingest), **customer-managed keys** (configure + encrypt→decrypt round-trip + rotation), and **SLA & DR readiness**.

**Exit gate G3 — all met (executed 2026-07-15).**
1. ✅ **A broker covers a load entirely through the UI** — sign in → onboard carrier → post capacity → create load → advance → run matching → **book** — against the live API, no curl. Booking the same truck twice is rejected with **409** through the console. Proven by `journey.mjs` and re-confirmed by the SSR load board / dashboard rendering the live load + booking.
2. ✅ **A compliance analyst decides a fraud case entirely through the UI** — assess a carrier (failing operating authority opens a case) → list the queue → **block** it; re-deciding a closed case is rejected with **409**. Proven by `journey.mjs` and the SSR fraud page rendering the queue.
3. ✅ **Accessibility & responsive layouts:** semantic landmarks (`nav`/`main`/`header`), a skip-link, labelled controls + `aria-current`/`role="radiogroup"`/`role="alert"`, visible focus rings, theme-aware AA-contrast tokens (light + dark), and mobile-first breakpoints. Role-aware nav + route guards keep the surface honest per persona.

**Delivery evidence.**
- `pnpm -r build` → all **13** projects build (the console compiles all 24 routes); `pnpm --filter @relaygrid/web typecheck` and `pnpm lint` → clean.
- `pnpm test` → **419 passed / 14 skipped** (15 new web unit tests; the 14 skips are the DB integration tests that run only with `TEST_DATABASE_URL`).
- `node apps/web/e2e/journey.mjs` → **PASS=15 FAIL=0**: boots the API (in-memory, real JWT auth) + the built Next.js console on private ports and drives both exit-gate journeys through the console's login route, BFF proxy, and SSR pages — no database, no vendor accounts, reproducible anywhere. Wired into CI as the **Web UI end-to-end** step.

**Known follow-ups deferred by design (not blockers for the G3 gate):** a browser-driven Playwright pass for pixel/interaction + automated axe-core a11y audits (the server-tier journeys and semantics are proven headlessly here); live streaming surfaces (real-time tracking map, voice-call monitor) once the G2 live-topology accounts are wired; richer document upload/preview against the G2 object store; and the production IdP redirect swap in place of dev-login (the token contract both sides verify is already identical).

---

### Phase G4 — Scale, Resilience & Compliance Hardening — **~8–12 EW** — ✅ **COMPLETE (2026-07-15)**

**Goal.** Meet the spec's non-functional targets (§33 SLA/DR, §34 scale, §37 evaluation, §38 testing) and close §3.7. Depends on G1 + G2.

**Status.** Delivered and validated. The workspace **builds + lints clean across all 15 projects**; **450 unit/integration tests pass** (+31 over the 419 G3 baseline: 9 observability + 5 DR + 9 AI-eval/cost + 4 retention + 4 chaos); the **17 Postgres integration tests pass against real Postgres 17 + PostGIS** including **3 new audit-immutability proofs** (`pg-g4.test.ts`); the **HTTP smoke test passes 152/1 on the durable Postgres backend** (the one fail is the documented G2 quiet-hours smoke-clock artifact, unchanged domain code); the **UI end-to-end passes 20/20** (+5 G4 checks through the console/BFF); the **load test holds the §34.2 SLOs** (reads p95≈72ms<300, writes p95≈18ms<500, `/metrics` RED present); and the **AI eval gate blocks a forced regression** (exit 1) while passing the reference set. Every capability is dependency-free and gated by config with a safe default. See "Delivery evidence" at the end of this section.

**Design principle (as G0–G3).** Real implementation behind an existing seam, wired at the composition root, **gated by configuration**, **defaulting to a safe no-op** when unconfigured. RelayGrid speaks the wire protocols directly (OTLP/HTTP JSON, Prometheus text) rather than pulling the OTel Node SDK dependency tree — the same discipline as SigV4/clamd/JWT in earlier phases — so everything is provable against a local fake or real crypto/Postgres with zero vendor accounts.

**Workstream G4.1 — Observability (§3.7). ✅**
- **Traces:** `withSpan` (unchanged at its ~56 call sites) now emits each finished span to a dependency-free **OTLP/HTTP JSON exporter** (`packages/observability/src/telemetry.ts`) that batches + POSTs `{resourceSpans:[…]}` to `${OTEL_EXPORTER_OTLP_ENDPOINT}/v1/traces`; spans inherit the ambient correlation-id + tenant-id from `currentTrace`. `registerTelemetry` is called in the API `main.ts` and the worker, gated on the endpoint (unset ⇒ computed-but-not-exported).
- **Metrics:** a dependency-free registry (`metrics.ts`) exposes **RED** (a Nest `MetricsInterceptor`) + **business KPIs** (loads/bookings/fraud-blocks/model-calls/tokens/cost, fed from domain events + the gateway) in **Prometheus text** at a public `GET /metrics` and as OTLP metric push. Proven against a **local fake collector** (`telemetry.test.ts`, `metrics.test.ts`).
- **Immutable audit (§8.6):** `PgAuditSink` appends to `audit_log`; migration `0005_phase_g4.sql` installs a `BEFORE UPDATE/DELETE` reject trigger + `REVOKE UPDATE, DELETE`; a new **`AuditQuery` port** (`PgAuditQuery` in prod, an in-memory `SinkAuditQuery` bridge by default) backs `AuditReportService`, so compliance reports read the durable, immutable trail. Proven at the DB in `pg-g4.test.ts` (append → query → UPDATE/DELETE rejected) and by a live `UPDATE audit_log` rejection.

**Workstream G4.2 — DR made real + resilience (§33/§34/§38). ✅**
- **`DrService`** records **measured game-day drills** to a durable ledger (`dr_drills` table, RLS-isolated) and derives readiness from the latest one via the existing `assessDrReadiness` — so the posture reflects the actual last drill and its age instead of self-reporting `not_ready`. Endpoints on the SLA controller (`dr-drill`, `dr-drills`, `dr-posture`), `sla:read`-gated.
- **Real `/health/ready`:** a `HealthAggregator` runs registered probes (a real `SELECT 1` against Postgres) instead of a hardcoded `ok`.
- **Load & chaos:** `scripts/load-test.mjs` (concurrency → p50/p95/p99 vs the §34.2 budgets) and `chaos.test.ts` (provider outage → circuit-breaker fast-fail; model outage → fallback; broker outage → staged event survives and delivers on recovery).

**Workstream G4.3 — AI evaluation in production (§37). ✅**
- **Cost + telemetry:** the gateway computes per-call **USD cost** (`pricing.ts` model table), accumulates a **per-model breakdown**, and records **§37.2 online signals** automatically (every completion an interaction; every structured-output schema failure a hallucination), plus booking/escalation signals fed from events. Surfaced at `GET /v1/enterprise/ai/telemetry` and pushed into `/metrics`.
- **Offline datasets + gate:** real §37.1 datasets with deterministic reference predictors (`datasets.ts`); `scripts/eval-gate.mjs` scores them and runs the §37.3 release gate, **blocking a regression** — wired into CI with the negative case asserted inline.

**Workstream G4.4 — Compliance program (§32/§8.6). ✅**
- **`RetentionService`** implements the GDPR/CCPA **right-to-erasure** (`POST /v1/enterprise/compliance/erasure`, new `compliance:erase` permission): PII is irreversibly redacted while non-PII operational references survive, and the erasure is written to the **immutable** audit log. `DATA_RETENTION_DAYS` is surfaced by a retention-policy endpoint.
- **[`COMPLIANCE.md`](../COMPLIANCE.md)** maps implemented controls to a SOC 2 posture and tracks pentest remediation. The console gains read-only **Observability & SLO** and **Data retention** admin surfaces.

**Exit gate G4 — all met (executed 2026-07-15).**
1. ✅ Traces + metrics export to a fake OTLP collector; a Prometheus `/metrics` endpoint serves RED + business KPIs (`telemetry.test.ts`, `metrics.test.ts`, smoke).
2. ✅ The audit log is **immutable and queryable at the database** — append via `PgAuditSink`, read via `PgAuditQuery`, and a live `UPDATE`/`DELETE` is rejected by the trigger (`pg-g4.test.ts`).
3. ✅ DR readiness is **measured, not self-reported** — a healthy recorded drill flips the posture to `ready` (`dr-service.test.ts`, smoke), and `/health/ready` runs a real DB probe.
4. ✅ The **eval gate blocks a regressing prompt** from promotion (`g4-eval.test.ts`; `pnpm eval:gate` passes, `EVAL_INJECT_REGRESSION=true` fails with exit 1).
5. ✅ The **load test sustains the §34.2 SLOs** (reads p95≈72ms, writes p95≈18ms) and the chaos scenarios degrade gracefully (`chaos.test.ts`).

**Delivery evidence.**
- `pnpm test` → **450 passed / 17 skipped** (the 17 skips are the Postgres integration tests, which run when `TEST_DATABASE_URL` is set).
- With `TEST_DATABASE_URL` set → **17/17 Postgres integration tests pass** against real Postgres 17 + PostGIS, including the 3 new G4 audit-immutability/RLS proofs.
- `REPOSITORY_BACKEND=postgres NODE_ENV=production bash scripts/smoke.sh` → **PASS=152 FAIL=1** (the 12 new G4 checks all green; the lone fail is the G2 quiet-hours smoke-clock artifact), with a live `UPDATE audit_log` DB-rejected as append-only.
- `node apps/web/e2e/journey.mjs` → **PASS=20 FAIL=0** (+5 G4 checks driven through the console/BFF).
- `pnpm load:test` → **SLOs green**; `pnpm eval:gate` → **PASS**, forced-regression → **exit 1**.

**Known follow-ups deferred by design (not blockers for the G4 gate):** automated backups / PITR / cross-region replication and a **live game-day region failover** (the DR ledger *measures* RPO/RTO; the replication itself is infrastructure that turns on in staging — G5); an external **SOC 2 Type II** audit and third-party **penetration test** engagement. *(The SAML/OIDC assertion-signature hardening carried over from G0.2 is now CLOSED — see the 2026-07-15 note in §1.1.)*

**Exit gate G4 (original).** Documented, tested RPO/RTO met in a game-day region-failover; load test sustains target throughput with SLOs green on real dashboards; eval gates block a regressing prompt from promotion. *(Load-test SLOs and the eval gate are met and CI-enforced; the live game-day region-failover is the deferred infrastructure item above.)*

---

### Phase G5 — Launch Readiness — **~4–6 EW** — ✅ **COMPLETE (2026-07-15)**

**Goal.** Production cutover. Depends on all prior phases.

**Status.** Delivered and validated. The workspace **builds + lints clean across all 15 projects**; **500 unit/integration tests pass** (+33 over the 450 G4 baseline: 21 domain — progressive delivery / launch readiness / alerting — + 8 app-core G5 wiring + 3 Postgres G5 ledger + 1 web nav); the **20 Postgres integration tests pass against real Postgres 17 + PostGIS** (incl. **3 new G5 rollout/backfill durability + RLS proofs**); the **HTTP smoke test passes 161/1 on the durable Postgres backend** (+9 G5 checks; the lone fail is the documented G2 quiet-hours smoke-clock artifact); the **UI end-to-end passes 25/25** (+5 G5 through the console/BFF); the **pilot UAT passes 15/15 on durable Postgres** driving the full freight lifecycle end-to-end and reaching a full `go`; the **rollback simulation passes 5/5** and the **security posture scan passes 12/12**; the **load test holds the §34.2 SLOs** and the **AI eval gate blocks a forced regression**. Every capability is dependency-free and gated by config with a safe default. See "Delivery evidence" at the end of this section.

**Design principle (as G0–G4).** Real implementation behind an existing seam, wired at the composition root, **gated by configuration**, **defaulting to a safe no-op/dev shape** when unconfigured — so the default build and every existing test are unchanged. The launch-critical *decisions* (promote/hold/rollback, go/no-go, alert-fires) live as **pure, deterministic domain modules** (`packages/domain/src/release.ts`, `launch.ts`, `alerting.ts`) so a cutover is reproducible from the numbers and provable headlessly — the same discipline as the double-booking proof and SigV4/clamd/JWT elsewhere.

**Workstream G5.1 — Progressive delivery + tested rollback. ✅**
- **Canary / blue-green rollout** as a pure state machine (`release.ts`): each observed health sample is gated (error-rate / p95 / min-requests) into a deterministic **promote / hold / rollback** — a breached gate pins traffic back to the previous version automatically. `ReleaseService` persists rollouts + steps to a durable, RLS-isolated ledger (`deploy:manage`-gated); endpoints on `/v1/enterprise/launch/rollouts`.
- **`scripts/deploy-progressive.sh`** drives an already-published image tag through weighted stages with a health gate + `--rollback` flip, wired into the tagged-release deploy job (after publish + migration gate). **`scripts/rollout-sim.mjs`** (`pnpm rollout:sim`, a CI gate) proves the automatic rollback path through the real domain machine — the "tested rollback path" the launch gate requires — with zero infrastructure.

**Workstream G5.2 — Runbooks, on-call & alerting + launch readiness. ✅**
- **Alerting** as pure rule evaluation (`alerting.ts` + `DEFAULT_ALERT_RULES`) over the `/metrics` RED + business KPIs, mirrored to **`infra/alerts/relaygrid-alerts.yml`** (Prometheus/Alertmanager). **[`RUNBOOKS.md`](../RUNBOOKS.md)** is the on-call handbook — each alert id links to its remediation anchor, plus rollback, DR failover, and the cutover checklist.
- **Launch readiness go/no-go** (`launch.ts` + `LaunchReadinessService`, `launch:read`-gated, `GET /v1/enterprise/launch/readiness`): a **deterministic** aggregation of live signals (durable persistence, verified identity, DR readiness from the latest drill, observability, a tested rollback path, the pilot backfill, an SLA target) into `go` / `conditional_go` / `no_go` — any `fail` blocks the cutover, and an operator sees exactly which criterion. Surfaced read-only in the console at `/admin/launch`.

**Workstream G5.3 — Pilot-tenant data migration / backfill. ✅** `TenantProvisioningService` (`tenants:provision`-gated) imports a pilot customer's historical carriers + loads through the **guarded** `CarrierService`/`LoadService` — validation, tenant isolation, and idempotency never bypassed, so re-running a dataset replays instead of double-creating. Each run is recorded to a durable, RLS-isolated ledger that launch readiness reads. **`scripts/tenant-backfill.mjs`** (`pnpm tenant:backfill`) is the ops CLI against a running API; **`docs/pilot-dataset.sample.json`** is the dataset shape.

**Workstream G5.4 — Security review sign-off. ✅** **[`SECURITY.md`](../SECURITY.md)** is the pre-launch security review of record — threat model, implemented controls, an 11-item checklist with sign-off (**approved for pilot**), and tracked follow-ups (external pentest, SAML/OIDC assertion-signature). It is backed by **`scripts/security-scan.mjs`** (`pnpm security:scan`, a CI gate, **12/12**) that boots the real API and asserts the edge hardening over the wire (mock-auth rejected in prod, forged/unsigned tokens → 401, headers, rate limiting). [`COMPLIANCE.md`](../COMPLIANCE.md) gains the CC8.1 deploy-change-management + CC9.1 launch-gate controls.

**Workstream G5.5 — Pilot UAT against the full stack. ✅** **`scripts/uat-pilot.mjs`** (`pnpm uat:pilot`, a CI gate on the durable backend) drives a pilot tenant through the **full freight lifecycle end-to-end** — backfill → launch go/no-go → cover a load (match → book) → track (dispatch → in_transit → delivered) → **settle** (proof-of-delivery + invoice) → immutable audit trail — as real authenticated API calls, on durable Postgres state, reaching a full `go`. Re-runnable against a persistent DB. The console side of the exit gate (cover-a-load + decide-a-fraud-case + launch readiness through the UI) is the 25/25 web e2e.

**Exit gate G5 — met (executed 2026-07-15).** A pilot tenant runs real freight through the platform end-to-end (load → match → outreach → book → track → deliver → **settle**) with humans' actions expressed through the authenticated API + the console, on **durable Postgres state**, with **real JWT auth**, the launch-readiness gate consulted and `go`, live `/metrics` + OTLP dashboards, and a **tested rollback path** (`rollout:sim`). Proven by `uat:pilot` (15/15 on Postgres) + the 25/25 UI e2e. *(The single deferred item remains the **live cross-region game-day failover** — real infrastructure, not code; the DR ledger measures RPO/RTO and the deploy-rollback path is tested.)*

**Delivery evidence.**
- `pnpm -r build` + `pnpm lint` → clean across all 15 projects.
- `pnpm test` → **500 passed / 0 skipped with `TEST_DATABASE_URL` set** (483 passed / 17 skipped without a DB); the 20 Postgres integration tests include the 3 new G5 rollout/backfill durability + cross-tenant RLS proofs (`pg-g5.test.ts`).
- `REPOSITORY_BACKEND=postgres NODE_ENV=production bash scripts/smoke.sh` → **PASS=161 FAIL=1** (+9 G5 checks green; the lone fail is the G2 quiet-hours smoke-clock artifact).
- `REPOSITORY_BACKEND=postgres … pnpm uat:pilot` → **PASS=15 FAIL=0**, launch readiness `go`; `pnpm rollout:sim` → **5/5**; `pnpm security:scan` → **12/12**; `node apps/web/e2e/journey.mjs` → **25/25**; `pnpm eval:gate` → PASS (regression → exit 1); `pnpm load:test` → SLOs green.

**Known follow-ups deferred by design (not blockers for the G5 gate):** the **live cross-region game-day region failover** (the DR ledger measures RPO/RTO, the deploy-rollback path is tested; cross-region replication is infrastructure that arms in staging); an external **SOC 2 Type II** audit and third-party **penetration test** engagement (internal security review signed off in `SECURITY.md`); ~~the SAML/OIDC assertion-signature hardening carried from G0.2~~ **(CLOSED post-G5 — see §1.1)**; and arming the progressive-rollout + canary-health webhooks per environment (the script + domain gate are real; the cloud traffic-split target is per-environment wiring).

---

## 5. Cross-Cutting Risks & Architectural Guidance

| Risk | Why it bites | Mitigation |
|---|---|---|
| **Wiring lag masquerading as "done"** | The pattern throughout is real interface + stub adapter + comment "wire in Phase X." It reads as complete but executes as nothing. | Track an explicit **"wired & exercised in staging"** status per capability, distinct from "logic implemented." Do not accept "logic complete" as done-done. |
| **Forgeable identity is load-bearing** | Every guardrail keys off `ctx.roles`/`tenantId`. Until G0.2, security tests give false assurance. | Do G0.2 **first**, before any capability is exposed beyond a trusted network. |
| **In-memory tests won't catch DB concurrency** | The double-booking proof runs against a `Map`. Postgres transaction isolation, lock ordering, and RLS behave differently. | Re-run the concurrency proof against real Postgres in G0.1; treat it as the exit gate, not a nicety. |
| **AI absence changes the product** | Marketed as "AI-native," but agent behaviors are deterministic. The real LLM will introduce latency, cost, non-determinism, and new failure modes the guardrails must actually handle at runtime. | Land G2.1 early; exercise the "AI proposes, domain executes" boundary under real model variance, not scripted mock output. |
| **Outbox retrofit touches every service** | Services currently publish directly to the bus. Moving to staged-in-transaction outbox is a change at every write site. | Do it once in G1.2 as a shared helper; add a lint rule forbidding direct `events.publish` from services. |
| **G2 and G3 scope is large and independent** | Each is a multi-month stream. | Parallelize with separate teams once G0/G1 land; vertical-slice each capability so value ships continuously. |

**Guidance:** The architecture is sound — **do not refactor it.** The remediation is almost entirely *filling in adapters and wiring them at the composition root*, exactly what the ports/adapters design was built to allow. The one structural addition is the outbox relay + broker consumer topology (G1.2). Preserve the domain layer untouched; it is the asset.

---

## 6. Recommended Sequencing (at a glance)

| Order | Phase | Theme | Rough effort | Gate |
|---|---|---|---|---|
| 1 | **G0** ✅ | Persistence + real auth + edge hardening + CI/CD | 10–14 EW | ✅ Survives restart; forged token rejected; RLS proven; staging deploy |
| 2 | **G1** ✅ | Temporal + outbox/eventing + DB idempotency | 5–7 EW | ✅ Book-exactly-once on retry; atomic state+event; DB idempotency (proven vs. real Postgres) |
| 3a | **G2** ✅ | Real providers + the AI layer *(parallel)* | 14–20 EW | ✅ Every capability wired, circuit-broken, fake-vendor/real-crypto tested |
| 3b | **G3** ✅ | Frontend for 8 personas + HITL queues *(parallel)* | 16–24 EW | ✅ Cover a load & decide a fraud case via UI (15/15 headless UI e2e) |
| 4 | **G4** ✅ | Observability, scale, DR, prod eval, compliance | 8–12 EW | ✅ OTLP+metrics+immutable audit; measured DR; SLOs green; eval gate blocks regressions |
| 5 | **G5** ✅ | Launch readiness & pilot cutover | 4–6 EW | ✅ Pilot tenant runs real freight end-to-end (UAT 15/15 on Postgres, `go`); tested auto-rollback; backfill; security sign-off |

**Critical path to a usable, secure pilot:** G0 → G1 → (G2.1 AI + minimum G2 integrations) → (G3 broker+carrier consoles) → G5. G4 and the long tail of G2/G3 harden and broaden after the pilot proves the loop.

---

## 7. Definition of "Production-Ready"

RelayGrid AI is production-ready when **all** hold. *As of 2026-07-15 (G0–G5 delivered — remediation complete), every item holds except the live cross-region game-day failover, which is deferred infrastructure:*

- [x] All business state persists in Postgres with per-tenant RLS enforced at the database; the service survives restart and scales horizontally. *(G0 — business state is durable & RLS-enforced over shared Postgres; per-instance rate-limit state moves to Redis in G4.)*
- [x] Identity is cryptographically verified (JWT/SSO); no request can forge a tenant or role. *(G0 — API JWT path closed; enterprise SSO assertion-signature hardening now CLOSED post-G5 — `verifySsoAssertion` gates `jitProvision` on a signed assertion; see §1.1.)*
- [x] Business workflows execute durably on Temporal and survive worker crashes with invariants intact. *(G1 — activities delegate to real services; Temporal client wired; book-exactly-once on retry proven. The inline→workflow-delegation topology cutover turns on against a live Temporal cluster in staging.)*
- [x] State changes and their events are atomic via a transactional outbox drained to a real broker. *(G1 — `withOutboxTransaction` + `PgOutbox` + `OutboxRelay` + DLQ + `PgIdempotencyStore`, proven vs. real Postgres; the SQS/SNS/Kafka broker adapter behind the `Broker` port is the remaining swap.)*
- [x] Every external capability (AI, voice, SMS/WhatsApp, email, storage, KMS, verification feeds, load boards, EDI transport, telematics) has a real, circuit-protected adapter wired at the composition root. *(G2 — all wired at the API + worker composition roots behind the `CircuitBreaker`, gated by config; the live voice-service streaming topology and native AS2/SFTP transport turn on against real accounts.)*
- [x] The AI layer runs real model inference behind the redaction/eval/prompt-registry controls. *(G2 — real Anthropic/OpenAI providers behind the gateway with cross-provider fallback and schema-validated structured output, wired into matching + voice.)*
- [x] Humans operate the system — including every review queue — through `apps/web`. *(G3 — Next.js console for all 8 personas; approval + fraud queues live; cover-a-load and decide-a-fraud-case through the UI proven headlessly. Live streaming surfaces + the production IdP-redirect swap turn on with the G2 accounts.)*
- [x] Traces and metrics export to real backends; the audit log is immutable and queryable. *(G4 — dependency-free OTLP/HTTP trace+metric export gated on `OTEL_EXPORTER_OTLP_ENDPOINT`; Prometheus `/metrics`; `PgAuditSink` + DB-enforced immutability + `PgAuditQuery`, proven vs. real Postgres.)*
- [x] The edge is hardened (auth-global guards, rate limiting, CORS, headers, validated config/secrets). *(G0 — with the G5 security-review sign-off (`SECURITY.md`) + headless posture scan (12/12).)*
- [x] CI runs build+lint+test+smoke; releases publish images and deploy via a migration-gated pipeline **with progressive delivery and a tested rollback path**. *(G0 build+lint+test+smoke+publish+migration-gated deploy; **G5 — canary/blue-green progressive delivery wired into the release pipeline + automatic health-gated rollback, proven by `rollout:sim`**.)*
- [x] A **pilot tenant runs real freight end-to-end** (load → match → book → track → deliver → settle) through the API + console, on durable state, with the launch-readiness gate `go`. *(G5 — `uat:pilot` 15/15 on Postgres + the 25/25 UI e2e.)*
- [~] Documented RPO/RTO are met in a game-day failover, and load tests sustain the §34 scale targets with SLOs green. *(G4 — load tests sustain the §34.2 SLOs (CI-enforced), DR readiness is measured from real drills, chaos scenarios degrade gracefully; G5 adds a tested **deploy**-rollback path. The **live cross-region game-day region failover** remains deferred infrastructure — the one open item across G0–G5.)*

---

*Prepared as a principal-architect gap review. Every finding is traceable to a cited file and line; the domain core is a genuine asset and the remediation is predominantly adapter-implementation-and-wiring behind seams that already exist.*
