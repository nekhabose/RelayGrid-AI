import { describe, it, expect } from 'vitest';
import { DEFAULT_ALERT_RULES, evaluateAlerts, type AlertRule } from './alerting';

describe('alerting rules (§G5 on-call)', () => {
  it('fires nothing on a healthy snapshot', () => {
    const firing = evaluateAlerts(DEFAULT_ALERT_RULES, {
      error_rate: 0.001,
      p95_latency_ms: 120,
      outbox_pending: 0,
      outbox_dead_letters: 0,
      ai_hallucination_rate: 0.0,
      fraud_blocks_per_min: 1,
      db_up: 1,
    });
    expect(firing).toEqual([]);
  });

  it('pages on a breached error-rate SLO', () => {
    const firing = evaluateAlerts(DEFAULT_ALERT_RULES, { error_rate: 0.2, db_up: 1 });
    expect(firing.map((f) => f.rule.id)).toContain('api-error-rate-high');
    expect(firing[0].rule.severity).toBe('page');
    expect(firing[0].observed).toBe(0.2);
  });

  it('does not fire on a metric that is absent from the snapshot (no data ≠ breach)', () => {
    const firing = evaluateAlerts(DEFAULT_ALERT_RULES, { error_rate: 0.001 });
    expect(firing).toEqual([]);
  });

  it('supports lt comparators (db down)', () => {
    const firing = evaluateAlerts(DEFAULT_ALERT_RULES, { db_up: 0 });
    expect(firing.map((f) => f.rule.id)).toContain('db-unreachable');
  });

  it('orders firing alerts most-severe first', () => {
    const firing = evaluateAlerts(DEFAULT_ALERT_RULES, {
      error_rate: 0.2, // page
      outbox_dead_letters: 3, // warn
      db_up: 1,
    });
    expect(firing[0].rule.severity).toBe('page');
    expect(firing[firing.length - 1].rule.severity).toBe('warn');
  });

  it('evaluates a custom rule set with gte/lte', () => {
    const rules: AlertRule[] = [
      { id: 'x', metric: 'q', comparator: 'gte', threshold: 10, severity: 'warn', description: 'q', runbook: 'r' },
    ];
    expect(evaluateAlerts(rules, { q: 10 })).toHaveLength(1);
    expect(evaluateAlerts(rules, { q: 9 })).toHaveLength(0);
  });
});
