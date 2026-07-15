# RelayGrid AI

AI-native freight operations and marketplace platform. This repository implements
**Phase 0 — Foundations** (the production-shaped, multi-tenant skeleton with every
cross-cutting guardrail) and the **Phase 1 — Broker-side load coverage** backend
correctness core: loads, carriers, availability + freshness, matching,
negotiation, and the **double-booking-safe** booking + cover-load workflow. See
[`plan.md`](./plan.md) for the full phased roadmap and per-epic status, and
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
  domain/         pure logic: RBAC, state machines, load/carrier/availability, matching, negotiation, booking
  events/         event envelope builder, in-memory bus, idempotency store, transactional outbox
  ai-gateway/     model routing + fallback, structured-output validation, prompt registry, redaction
  providers/      telephony/email/SMS/maps/compliance interfaces, circuit breaker, no-op adapters
  db/             Drizzle schema, Postgres RLS migrations (incl. double-booking unique index), repository
  app-core/       in-memory adapters, authorization, and the Phase 1 services + cover-load orchestrator
apps/
  api/            NestJS HTTP layer: /v1/loads, /v1/carriers, /v1/availability, /v1/bookings, /v1/dashboard
  workflow-worker/ Temporal worker + cover-load & tracking workflows (human-approval signals) + client
```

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

# Run the API with in-memory backends (no infra required):
pnpm -r build && node apps/api/dist/main.js
pnpm smoke           # end-to-end HTTP smoke test against a running API

# Real infrastructure (Postgres+PostGIS, Redis, Temporal, LocalStack):
pnpm infra:up
pnpm db:migrate      # apply SQL migrations incl. PostGIS + row-level security
pnpm dev:worker      # start the Temporal worker
```

### Calling the API

Phase 0 uses a mock bearer token — base64url-encoded JSON `{ userId, tenantId,
roles }` (replaced by WorkOS/Auth0 JWTs in Phase 0.2 hardening):

```bash
TOKEN=$(printf '{"userId":"u1","tenantId":"tenant-a","roles":["dispatcher"]}' | base64 | tr '+/' '-_' | tr -d '=')
curl -s -X POST http://localhost:3000/v1/ping \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -H 'idempotency-key: demo-1' -d '{"message":"cover load 42"}'
```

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
| Human approves an exception | escalation triggers + `ReviewRequest` queue + Temporal approval signal; `cover-load.test.ts` |
| **Book one carrier with no double-booking** | `BookingService` + `InMemoryBookingStore` + `bookings_unique_truck_idx`; **concurrency proof** in `app-core/booking.test.ts` and over HTTP in `smoke.sh` |
| No autonomous booking on stale availability | `checkFreshness`/`assertBookableFreshness` (§12.4); `availability.test.ts`, `booking.test.ts` |
| All actions audited; tenant data isolated; critical actions idempotent | `audit()` on every service; `InMemoryStore`/RLS; idempotency keys throughout |
| Recoverable, durable orchestration | `CoverLoadOrchestrator` + Temporal `coverLoadWorkflow` |

Run the whole flow: `pnpm test` (90 tests) and, against a running API,
`pnpm smoke` (19 HTTP checks incl. the double-booking `409`).

## Next: Phase 2 — TMS & tracking

External TMS sync, shipment tracking to delivery with exception handling, the
email agent, and PoD capture. Plus the deferred Phase 1 surfaces: the `apps/web`
broker/operator dashboards and the live telephony `voice-service`.
