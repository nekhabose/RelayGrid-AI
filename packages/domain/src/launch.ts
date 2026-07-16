/**
 * Launch readiness (Phase G5 — the production go/no-go). Pure, DETERMINISTIC
 * aggregation of the launch-gate checklist into a single decision. The service layer
 * supplies each criterion's live status (DR posture, SLA target defined, security
 * posture, pilot backfill complete, a tested rollback path, prior-phase evidence); this
 * module only classifies. Keeping the decision pure means the go/no-go is auditable and
 * reproducible from the checklist — no model, and no human gut-feel, silently flips it.
 */

export type CriterionStatus = 'pass' | 'warn' | 'fail';

export type CriterionCategory =
  | 'durability'
  | 'security'
  | 'resilience'
  | 'observability'
  | 'delivery'
  | 'data'
  | 'product';

export interface LaunchCriterion {
  key: string;
  description: string;
  category: CriterionCategory;
  status: CriterionStatus;
  /** Evidence / reason for the status (shown on the go/no-go report). */
  detail: string;
}

export type LaunchDecision = 'go' | 'conditional_go' | 'no_go';

export interface LaunchReadinessResult {
  decision: LaunchDecision;
  /** Keys of every `fail` criterion — these block launch. */
  blockers: string[];
  /** Keys of every `warn` criterion — launch is allowed but flagged. */
  warnings: string[];
  passed: number;
  total: number;
  criteria: LaunchCriterion[];
}

/**
 * Aggregate the checklist. Any `fail` ⇒ `no_go`; else any `warn` ⇒ `conditional_go`;
 * else `go`. An empty checklist is `no_go` (nothing has been proven).
 */
export function assessLaunchReadiness(criteria: LaunchCriterion[]): LaunchReadinessResult {
  const blockers = criteria.filter((c) => c.status === 'fail').map((c) => c.key);
  const warnings = criteria.filter((c) => c.status === 'warn').map((c) => c.key);
  const passed = criteria.filter((c) => c.status === 'pass').length;

  let decision: LaunchDecision;
  if (criteria.length === 0 || blockers.length > 0) decision = 'no_go';
  else if (warnings.length > 0) decision = 'conditional_go';
  else decision = 'go';

  return { decision, blockers, warnings, passed, total: criteria.length, criteria };
}
