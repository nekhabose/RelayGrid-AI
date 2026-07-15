'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { callApi, type ClientError } from '@/lib/client-api';

/** Enterprise SLA + DR readiness (§33): define targets, evaluate a window, and
 *  classify disaster-recovery posture. */
export function SlaManager({ hasSla }: { hasSla: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [evalResult, setEvalResult] = useState<string | null>(null);
  const [drResult, setDrResult] = useState<string | null>(null);

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setMsg(null);
    try {
      return await fn();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as ClientError).message });
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  async function define() {
    await run(async () => {
      await callApi('/v1/enterprise/sla', {
        method: 'PUT',
        body: { tier: 'enterprise', uptimeObjective: 0.999, latencyP95Ms: 500, supportResponseMins: 30 },
      });
      setMsg({ tone: 'success', text: 'Enterprise SLA defined (99.9% uptime, 500ms p95).' });
      router.refresh();
    });
  }

  async function evaluate() {
    const res = await run(() =>
      callApi<{ compliant: boolean }>('/v1/enterprise/sla/evaluation', {
        body: {
          windowStart: '2026-07-01T00:00:00.000Z',
          windowEnd: '2026-08-01T00:00:00.000Z',
          uptimeObserved: 0.9995,
          latencyP95Ms: 400,
          supportResponseMins: 15,
        },
      }),
    );
    if (res) setEvalResult(res.compliant ? 'Compliant' : 'Breached');
  }

  async function drReadiness() {
    const res = await run(() =>
      callApi<{ level: string }>('/v1/enterprise/sla/dr-readiness', {
        body: {
          target: { rpoMinutes: 5, rtoMinutes: 60, minHealthyRegions: 2 },
          observation: { replicationLagMinutes: 15, measuredRtoMinutes: 40, healthyRegions: ['us-east-1'], lastDrillAgeDays: 5 },
        },
      }),
    );
    if (res) setDrResult(res.level);
  }

  return (
    <div className="stack">
      {msg ? (
        <div className={`banner ${msg.tone}`} role="status">
          {msg.text}
        </div>
      ) : null}
      <div className="card">
        <h2>SLA & DR controls</h2>
        <div className="inline-actions">
          <button className="btn primary" onClick={define} disabled={busy}>
            {hasSla ? 'Re-define SLA' : 'Define enterprise SLA'}
          </button>
          <button className="btn" onClick={evaluate} disabled={busy}>
            Evaluate window
          </button>
          <button className="btn" onClick={drReadiness} disabled={busy}>
            Check DR readiness
          </button>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          {evalResult ? <span className={`chip ${evalResult === 'Compliant' ? 'success' : 'danger'}`}>Window: {evalResult}</span> : null}
          {drResult ? <span className={`chip ${drResult === 'ready' ? 'success' : drResult === 'not_ready' ? 'danger' : 'warn'}`}>DR: {drResult}</span> : null}
        </div>
      </div>
    </div>
  );
}
