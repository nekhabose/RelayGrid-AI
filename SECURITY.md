# RelayGrid AI — Security Review & Sign-Off

**Phase G5 (Launch Readiness).** This is the pre-launch security review of record: the
threat model, the implemented controls, the review checklist with sign-off, and the
tracked follow-ups. It is backed by an **executable** posture gate —
[`scripts/security-scan.mjs`](./scripts/security-scan.mjs) (`pnpm security:scan`) — that
boots the real API and asserts the edge hardening over the wire, so this document cannot
silently drift from the running system. Control-to-SOC-2 mapping lives in
[`COMPLIANCE.md`](./COMPLIANCE.md).

---

## 1. Threat model (summary)

| Asset | Threat | Primary control |
|---|---|---|
| Tenant data | Cross-tenant read/write | Postgres **RLS** enforced via a non-superuser role (G0) + app-layer `authorize()` (defense in depth) |
| Identity | Forged tenant/role | Cryptographic **JWT verification**, algorithm pinned (defeats `alg:none` / RS↔HS confusion); `AUTH_MODE=mock` **forbidden in production** (G0.2) |
| Money-adjacent actions | Autonomous mistake / fraud | "AI proposes, domain executes"; money-adjacent → **human review**; deterministic guardrails |
| Documents | Malware / tampering | Real ClamAV INSTREAM scan, fail-closed → quarantine; S3 SigV4, no byte-proxying (G2) |
| Encryption keys | Key compromise | AES-256-GCM envelope encryption; per-tenant KEK via HKDF; a revoked KEK cannot decrypt (G2) |
| Audit trail | Tampering / repudiation | `audit_log` **physically immutable** (DB trigger + REVOKE); queryable (G4) |
| Availability | DoS / resource exhaustion | Rate limiting, circuit breakers on every provider, `/health/ready` draining (G0/G2/G4) |
| Supply chain | Malicious dependency | Dependency-light by design — vendor protocols (JWT, SigV4, clamd, OTLP) implemented directly; `pnpm --frozen-lockfile` in CI |

---

## 2. Implemented controls

- **Identity & access.** Dependency-free HS256/RS256 JWT verification (`common/jwt.ts`),
  algorithm pinned, `exp`/`nbf`/`iss`/`aud` enforced; global `AuthGuard` + `RbacGuard`
  (`@Public()` opt-out for health only) so no controller ships unauthenticated;
  deterministic RBAC grant map (`packages/domain/src/rbac.ts`); short-lived
  service-to-service tokens.
- **Enterprise SSO.** Cryptographic **SAML/OIDC assertion-signature verification** on the
  JIT-provisioning path (`packages/domain/src/sso-assertion.ts`): `jitProvision` requires a
  signed assertion (compact JWS — OIDC `id_token` / broker-normalized SAML) and derives the
  subject/email/attributes from the *verified* payload only; RS256/384/512 (IdP cert) + HS256,
  algorithm pinned, `iss`/`aud`/`exp`/`nbf` enforced. A forged/tampered/wrong-issuer/expired
  assertion → 401 (audited). No caller-supplied attribute map is trusted.
- **Tenant isolation.** RLS `FORCE ROW LEVEL SECURITY` on every tenant-owned table,
  enforced against a non-superuser role; proven cross-tenant = 0 rows at the DB
  (`pg-adapters.test.ts`, `pg-g1/g4/g5.test.ts`).
- **Edge hardening.** CORS allowlist, security headers (CSP/HSTS/nosniff/frame-deny/…,
  `X-Powered-By` stripped), fixed-window rate limiter, Zod body validation, a typed error
  envelope. Fail-fast config (Zod at boot) rejects a weak/absent JWT secret, a missing
  `DATABASE_URL` in postgres mode, and `AUTH_MODE=mock` in production.
- **Data protection.** AES-256-GCM customer-managed keys; TLS in transit (infra);
  Secrets Manager for secrets (Terraform); GDPR/CCPA **right-to-erasure**
  (`compliance:erase`) with the erasure itself written to the immutable audit log.
- **Durability & integrity.** Transactional outbox (atomic state+event), DB-enforced
  idempotency, immutable audit log, forward-only additive migrations.
- **Observability.** OTLP traces + Prometheus metrics + the immutable audit trail give
  detection and forensics; alert rules + runbooks ([`RUNBOOKS.md`](./RUNBOOKS.md)) drive
  response.

---

## 3. Pre-launch review checklist

| # | Control | Status | Evidence |
|---|---|---|---|
| 1 | No forgeable identity; mock auth blocked in prod | ✅ | `security:scan` #1–#4, `edge.test.ts` |
| 2 | Cross-tenant isolation at the DB (RLS, non-superuser) | ✅ | `pg-adapters.test.ts`, `pg-g5.test.ts` |
| 3 | RBAC enforced at edge + service (defense in depth) | ✅ | `rbac.test.ts`, guard tests, `g5-wiring.test.ts` (denials) |
| 4 | Hardening headers + rate limiting over the wire | ✅ | `security:scan` #3–#5, `edge.test.ts` |
| 5 | Secrets never in source; validated at boot | ✅ | Zod config fail-fast; Terraform Secrets Manager |
| 6 | Malware scanning fail-closed; no byte-proxying | ✅ | `document-service` + ClamAV adapter (G2) |
| 7 | Real cryptography for CMK (no XOR/mock) | ✅ | `aes-kms.test.ts` (G2) |
| 8 | Immutable, queryable audit trail | ✅ | `pg-g4.test.ts` (UPDATE/DELETE rejected) |
| 9 | Right-to-erasure implemented + audited | ✅ | `retention-service.test.ts` (G4) |
| 10 | Tested rollback + DR posture measured | ✅ | `rollout:sim`, `dr-service.test.ts`, `pg-g5.test.ts` |
| 11 | Dependencies pinned; supply-chain surface minimal | ✅ | `pnpm --frozen-lockfile`; vendor protocols implemented directly |

**`pnpm security:scan` → 12/12 PASS** (executed against the built API).

---

## 4. Tracked follow-ups (deferred by design)

- **External penetration test** — a third-party pentest engagement is scheduled as part of
  the SOC 2 Type II program; findings will be tracked to remediation in `COMPLIANCE.md`.
- **Automated dependency + container scanning** (SCA/SBOM) wired into CI, and secret
  scanning on the repo.
- **KMS in the customer's own HSM** (AWS/GCP/Azure KMS adapter behind the existing
  `KmsProvider` port) for tenants that require it.

---

## 5. Sign-off

| Role | Decision | Basis |
|---|---|---|
| Security review (principal) | **Approved for pilot** | All checklist items ✅; `security:scan` green; follow-ups §4 tracked and non-blocking for a controlled pilot |
| Conditions | Pilot only | External pentest + SOC 2 Type II complete before general availability |

*This sign-off authorizes a controlled pilot cutover (a single, consenting pilot tenant),
not general availability. The launch go/no-go (`GET /v1/enterprise/launch/readiness`)
consults the same posture at cutover time.*
