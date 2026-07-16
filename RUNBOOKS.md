# RelayGrid AI — Operational Runbooks & On-Call

**Phase G5 (Launch Readiness).** This is the on-call operator's handbook: the alerting
contract, incident response, the rollback/failover procedures, and the launch go/no-go.
Every alert rule in [`packages/domain/src/alerting.ts`](./packages/domain/src/alerting.ts)
links to an anchor here by id, so a page carries its own remediation.

> **Golden rule.** RelayGrid's safety comes from *deterministic domain logic + human
> review of money-adjacent actions*. When in doubt, **degrade toward review, not toward
> autonomy** — pause automation, route to a human queue, and page. No incident is worth
> letting the agent act unreviewed.

---

## 1. On-call

- **Rotation.** Primary + secondary, weekly handoff. The primary ack's within 5 min for a
  `page`, 30 min for a `warn`. The secondary is the escalation after 15 min unacked.
- **Severities** (from the alert rules): `page` → wake someone now; `warn` → handle within
  the hour; `info` → next business day.
- **Where to look first.** `GET /metrics` (Prometheus RED + business KPIs), the OTLP trace
  backend (per-request spans, correlation-id + tenant-id), and the immutable `audit_log`
  (who did what). Every request carries an `x-correlation-id`; grep it across logs/traces.
- **Comms.** Open an incident channel, post the correlation-id and the firing alert, and
  update every 30 min until resolved. File a postmortem for any `page`.

---

## 2. Alert runbook (by rule id)

### `high-error-rate` — API error rate > 5% {#high-error-rate}
1. Check `/metrics` `error_rate` and the trace backend for the failing route(s).
2. If it started at a deploy: **roll back** (§3). If a dependency is down: check the
   circuit-breaker state — a provider outage should be fast-failing, not erroring.
3. If Postgres-related, jump to [`database-unreachable`](#database-unreachable).

### `latency-slo-breach` — p95 latency > 500ms (§34.2 write SLO) {#latency-slo-breach}
1. Confirm on `/metrics` `p95_latency_ms`; identify the slow route from traces.
2. Common causes: DB connection saturation (scale the pool / add a read replica), a slow
   provider call inside a request path (should be async/circuit-broken), or a hot tenant.
3. If a recent deploy regressed latency, **roll back** (§3). The canary gate (§3) is
   configured to catch this automatically before full promotion.

### `outbox-backlog` — outbox pending > 1000 {#outbox-backlog}
1. The `OutboxRelay` (in the `workflow-worker`) has stalled or fallen behind. Check the
   worker is running and the `relaygrid_relay` role can reach Postgres.
2. Relay drains with `FOR UPDATE SKIP LOCKED`, so it is safe to run more worker replicas —
   scale the worker to burn down the backlog.
3. If the broker (SQS/SNS/Kafka) is the bottleneck, check its health; the outbox is durable
   so nothing is lost while it recovers.

### `outbox-dead-letters` — poison events dead-lettered > 0 {#outbox-dead-letters}
1. A single event exceeded `maxAttempts` and was dead-lettered (by design — one poison
   event never blocks the queue head). Inspect the dead-lettered payload.
2. Fix the downstream consumer or the event shape, then re-drive the dead-letter.

### `ai-degraded` — AI structured-output failure rate > 10% {#ai-degraded}
1. The model/provider is returning malformed structured output. The gateway already
   fails **closed** (an invalid extraction becomes a non-quote, never an invented price),
   so there is no correctness risk — this is a quality/cost alert.
2. Check `/v1/enterprise/ai/telemetry` for the per-model breakdown; the gateway's
   cross-provider fallback should already be shifting to the secondary provider.
3. If both providers are degraded, confirm the deterministic paths (matching ranking,
   negotiation policy) are unaffected — they are model-independent by design.

### `fraud-spike` — fraud blocks/min > 20 {#fraud-spike}
1. Either a real attack or an upstream verification-feed error (FMCSA/insurance).
2. Check whether the spike correlates with a single feed returning `inactive` for many
   carriers (a feed outage is fail-safe: it keeps the conservative value + logs). If the
   feed is wrong, the blocks are false positives — the compliance analyst can re-decide
   cases through the console once the feed recovers.

### `database-unreachable` — readiness probe failing {#database-unreachable}
1. `GET /health/ready` runs a real `SELECT 1`; a failing instance should be **drained** by
   the load balancer automatically. Confirm the LB removed it.
2. Check RDS health, connection count, and failover state. If the primary is down, execute
   the **DR failover** (§4).

---

## 3. Progressive delivery & rollback {#rollback}

RelayGrid ships behind a **canary or blue-green rollout** (see
[`packages/domain/src/release.ts`](./packages/domain/src/release.ts) and
[`scripts/deploy-progressive.sh`](./scripts/deploy-progressive.sh)).

**Automatic rollback.** Each stage soaks, then a health sample is fed to the rollout. The
gate (default: error rate ≤ 2%, p95 ≤ 500ms, ≥ 20 requests) decides promote / hold /
**rollback**. A breached gate pins traffic back to the previous version — no human needed.

**Manual rollback (fast path).**
```bash
# Roll a deployment back to the last-known-good image tag (blue-green flip):
IMAGE_TAG=<last-good-tag> bash scripts/deploy-progressive.sh --rollback
```
1. Identify the last-good tag from the release history (GHCR / `git tag`).
2. Run the rollback; it flips 100% of traffic back and records the terminal state.
3. Confirm `/metrics` `error_rate` and `p95_latency_ms` recover, then post-mortem the bad
   release. Migrations are **forward-only and additive** (0000–0006), so a code rollback
   never requires a schema rollback.

**Prove the rollback path before launch.** `scripts/deploy-progressive.sh --simulate`
drives a bad canary through the domain state machine and asserts it rolls back — this is
the "tested rollback path" the launch gate (§5) checks.

---

## 4. Disaster recovery — region failover {#dr-failover}

DR readiness is **measured**, not assumed: each game-day drill is recorded to the
`dr_drills` ledger and `GET /v1/enterprise/sla/dr-posture` derives `ready` / `degraded` /
`not_ready` from the latest drill's RPO/RTO/healthy-regions and its age.

**Failover procedure.**
1. Declare the incident; confirm the primary region is unrecoverable (not a transient blip).
2. Promote the standby Postgres replica (RDS Multi-AZ / cross-region replica).
3. Repoint the app's `DATABASE_URL` (Secrets Manager) and roll the fleet.
4. Verify `GET /health/ready` is green in the new region and business KPIs resume on
   `/metrics`.
5. **Record the drill/incident** via `POST /v1/enterprise/sla/dr-drill` with the measured
   replication lag (RPO) and restore time (RTO) so the posture reflects reality.

**Targets** (configurable via `DR_RPO_MINUTES` / `DR_RTO_MINUTES` / `DR_MIN_HEALTHY_REGIONS`):
default RPO ≤ 5 min, RTO ≤ 60 min, ≥ 2 healthy regions.

---

## 5. Launch readiness (go / no-go) {#launch}

Before a pilot cutover, run the go/no-go — it is a **deterministic** aggregation of live
signals (no gut-feel flips it):
```bash
curl -s $BASE/v1/enterprise/launch/readiness -H "authorization: Bearer $TOKEN" | jq .decision
# -> "go" | "conditional_go" | "no_go"   (+ per-criterion blockers/warnings)
```
Criteria: durable persistence (Postgres+RLS), verified identity (no mock auth in prod), DR
readiness (from a recent drill), observability export, a **tested rollback path**, the
**pilot backfill**, and a contracted SLA. Any `fail` ⇒ `no_go`; any `warn` ⇒
`conditional_go`; all `pass` ⇒ `go`. The console surfaces the same at
`/admin/launch`.

**Pilot cutover checklist.**
1. `readiness` is `go` (or a signed-off `conditional_go`).
2. Backfill the pilot tenant: `scripts/tenant-backfill.mjs` (idempotent — safe to re-run).
3. Security review sign-off recorded in [`SECURITY.md`](./SECURITY.md).
4. Roll out via `scripts/deploy-progressive.sh` (canary) and watch the gate.
5. Run the pilot UAT: `pnpm uat:pilot` — the full freight lifecycle end-to-end.
6. On-call staffed; this runbook linked in the incident channel topic.

---

## 6. Common operations

| Task | Command |
|---|---|
| Health / readiness | `curl $BASE/health` · `curl $BASE/health/ready` |
| Metrics scrape | `curl $BASE/metrics \| grep relaygrid_` |
| Evaluate alert rules | fed from `/metrics`; see `evaluateAlerts` + `DEFAULT_ALERT_RULES` |
| Launch go/no-go | `GET /v1/enterprise/launch/readiness` |
| Record a DR drill | `POST /v1/enterprise/sla/dr-drill` |
| Start a canary | `POST /v1/enterprise/launch/rollouts` |
| Roll back | `bash scripts/deploy-progressive.sh --rollback` |
| Backfill a pilot tenant | `node scripts/tenant-backfill.mjs` |
| Security posture scan | `node scripts/security-scan.mjs` |
| Right-to-erasure (GDPR/CCPA) | `POST /v1/enterprise/compliance/erasure` |
