# RelayGrid AI

AI-native freight operations and marketplace platform. This repository currently
implements **Phase 0 — Foundations**: a production-shaped, multi-tenant skeleton
with every cross-cutting guardrail in place, on which Phase 1 (broker-side load
coverage) is built. See [`plan.md`](./plan.md) for the full phased roadmap and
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
  domain/         pure logic: RBAC engine, state-machine helper, load lifecycle, Ping aggregate
  events/         event envelope builder, in-memory bus, idempotency store, transactional outbox
  ai-gateway/     model routing + fallback, structured-output validation, prompt registry, redaction
  providers/      telephony/email/SMS/maps/compliance interfaces, circuit breaker, no-op adapters
  db/             Drizzle schema, Postgres RLS migration, tenant-scoped repository
  app-core/       in-memory adapters, authorization policy, the reference application flow
apps/
  api/            NestJS HTTP layer (auth → tenant → RBAC guards → application services)
  workflow-worker/ Temporal worker + reference durable workflow + WorkflowClient adapter
```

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

## Next: Phase 1

Broker-side load coverage — onboarding, load management, matching (PostGIS),
outreach, the outbound voice agent, negotiation, human-in-the-loop, and the
double-booking-safe booking workflow. The `Ping` aggregate and its flow are the
template each Phase 1 command service follows.
