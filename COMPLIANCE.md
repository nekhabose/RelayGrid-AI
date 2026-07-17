# RelayGrid AI — Compliance Program (Phases G4–G5)

This document maps RelayGrid's implemented controls to a SOC 2 Type II readiness
posture and records the data-protection and penetration-test program. It is the
"compliance program" workstream of Phase G4, extended by the Phase G5 launch-readiness
controls — progressive delivery with a tested rollback path, and the security review
sign-off in [`SECURITY.md`](./SECURITY.md) (see [`gap.md`](./gap.md) §4). Controls marked
✅ are implemented in code and proven by tests; controls marked ⏳ are process/topology
items that turn on with the production environment.

## 1. SOC 2 Trust Services Criteria → control mapping

### Security (Common Criteria)

| Control | Where implemented | Status |
|---|---|---|
| CC6.1 — Logical access / authentication | Cryptographic JWT (HS256/RS256), `alg` pinned, global `AuthGuard` (G0.2, `apps/api/src/common/jwt.ts`) | ✅ |
| CC6.1 — Authorization (RBAC) | Deterministic grant map, `RbacGuard` + service-layer `authorize()` (`packages/domain/src/rbac.ts`) | ✅ |
| CC6.1 — Tenant isolation | Postgres RLS `FORCE ROW LEVEL SECURITY` via non-superuser role (G0.1, migrations 0000–0002) | ✅ |
| CC6.6 — Edge hardening | CORS allowlist, security headers, rate limiting (G0.3, `apps/api/src/common/security.ts`) | ✅ |
| CC6.7 — Encryption of sensitive data | AES-256-GCM envelope encryption, per-tenant KEK via HKDF (G2.7, `packages/app-core/src/aes-kms.ts`) | ✅ |
| CC7.2 — Monitoring / anomaly detection | OTLP traces + Prometheus metrics + audit anomaly detection (G4, `packages/observability`) | ✅ |
| CC7.3 — Incident readiness (DR) | Measured DR drills + readiness assessment (G4, `packages/app-core/src/dr-service.ts`) | ✅ |
| CC8.1 — Change management (AI) | Eval-gated prompt promotion + release gates (G4, `packages/ai-gateway`) | ✅ |
| CC8.1 — Change management (deploy) | Progressive delivery (canary/blue-green) with a health-gated, **automatic rollback** (G5, `packages/domain/src/release.ts`) | ✅ |
| CC9.1 — Launch readiness gate | Deterministic go/no-go over live posture (G5, `packages/app-core/src/launch-readiness-service.ts`) | ✅ |

### Availability

| Control | Where implemented | Status |
|---|---|---|
| A1.1 — Capacity / performance targets | Load-test harness vs §34.2 SLOs (`scripts/load-test.mjs`) | ✅ |
| A1.2 — Backup & recovery | DR drill ledger measures RPO/RTO; automated backups/PITR | ⏳ (topology) |
| A1.2 — Resilience | Circuit breakers, transactional outbox + DLQ, idempotency, graceful degradation (G1/G2) | ✅ |
| A1.3 — Recovery testing | Game-day drill recording + readiness gate; **tested deploy-rollback path** (`scripts/rollout-sim.mjs`); live region failover | ✅ ledger + rollback / ⏳ live failover |

### Confidentiality

| Control | Where implemented | Status |
|---|---|---|
| C1.1 — Confidential data identified & protected | KMS envelope encryption; PII redaction in the AI gateway | ✅ |
| C1.2 — Disposal | Right-to-erasure irreversibly redacts PII (`packages/app-core/src/retention-service.ts`) | ✅ |

### Processing Integrity

| Control | Where implemented | Status |
|---|---|---|
| PI1.1 — Input validation | Zod request validation + typed error envelope (G0) | ✅ |
| PI1.2 — Exactly-once money-critical ops | DB UNIQUE booking constraint + idempotency store (G0/G1) | ✅ |
| PI1.4 — Model output integrity | Schema-validated structured output; no-invented-facts boundary (G2) | ✅ |

### Privacy

| Control | Where implemented | Status |
|---|---|---|
| P4.2 — Retention | Configurable retention window (`DATA_RETENTION_DAYS`) surfaced by `RetentionService.policy()` | ✅ |
| P5.1 — Data-subject erasure | `POST /v1/enterprise/compliance/erasure`, `compliance:erase`-gated, audited | ✅ |
| P8.1 — Auditability of privacy actions | Erasure writes to the immutable `audit_log` (G4) | ✅ |

## 2. Immutable audit trail (SOC 2 CC4/CC7, spec §8.6)

Every authorization decision, agent action, and state change writes an
`AuditRecord`. Since Phase G4 the trail is durable and **physically immutable**:

- `PgAuditSink` appends to `audit_log`;
- migration `0005_phase_g4.sql` installs a `BEFORE UPDATE OR DELETE` reject
  trigger and `REVOKE UPDATE, DELETE` from the application role;
- `PgAuditQuery` serves the compliance report from the durable trail.

Proven by `packages/db/src/pg-g4.test.ts` (append → query → UPDATE/DELETE rejected
at the database).

## 3. Data retention & right-to-erasure (GDPR Art. 17 / CCPA)

- **Retention window:** `DATA_RETENTION_DAYS` (default ~7 years) is validated at
  boot and reported by `GET /v1/enterprise/compliance/retention-policy`.
- **Erasure:** `RetentionService.eraseSubject` irreversibly redacts a subject's
  PII (name, phone, email, precise location) while preserving non-PII operational
  fields so downstream references and analytics remain valid. Consent is voided.
- **Auditability:** the erasure action is written to the immutable audit log — the
  record of *what was erased, by whom, and why* outlives the PII it removed.
- **Authorization:** `compliance:erase`, granted to `compliance_analyst`,
  `administrator`, `org_owner`, and `platform_administrator`.

Proven by `packages/app-core/src/retention-service.test.ts`.

## 4. Penetration-test remediation tracker

RelayGrid's architecture closes the classic web-app pentest findings by
construction; remaining items are environment/process:

| Finding class | Mitigation | Status |
|---|---|---|
| Broken authentication (forgeable identity) | Cryptographic JWT, `alg` pinned, `AUTH_MODE=mock` forbidden in prod | ✅ Closed (G0.2) |
| Broken access control / IDOR | RLS at the DB + RBAC at the edge and service layer | ✅ Closed (G0.1/G0.2) |
| Injection | Parameterized queries throughout; Zod validation | ✅ Closed |
| Cryptographic failures | AES-256-GCM authenticated encryption; no home-grown crypto in the data path | ✅ Closed (G2.7) |
| Security misconfiguration | Fail-fast config schema; security headers; least-privilege DB roles | ✅ Closed (G0.3) |
| SSRF / vendor egress | Vendor calls go through typed adapters behind circuit breakers | ✅ Closed (G2) |
| Insufficient logging & monitoring | OTLP traces, metrics, immutable audit log | ✅ Closed (G4) |
| SSO assertion-signature verification (enterprise JIT) | SAML/OIDC assertion signature verification (`verifySsoAssertion`; signed-assertion-gated `jitProvision`) | ✅ Closed (post-G5) |
| Third-party pentest engagement | External firm engagement + remediation cycle | ⏳ Process (internal review signed off in [`SECURITY.md`](./SECURITY.md); `pnpm security:scan` 12/12) |

## 5. Deferred by design (turn on with the production environment)

- Automated backups / PITR / cross-region replication (the DR ledger *measures*
  RPO/RTO; the replication itself is infrastructure);
- Live game-day region failover (the drill recording + readiness gate are real);
- External SOC 2 Type II audit engagement and evidence collection window;
- Third-party penetration test and its remediation cycle.
