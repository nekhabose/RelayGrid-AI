import { PageHeader, Card } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { apiGetOrNull } from '@/lib/server-api';
import { KeyValues } from '@/components/KeyValues';

export const dynamic = 'force-dynamic';

interface AiTelemetry {
  wired: boolean;
  usage: { calls: number; inputTokens: number; outputTokens: number; totalLatencyMs: number; costUsd: number };
  breakdown: Array<{ model: string; provider: string; calls: number; costUsd: number }>;
  online: Record<string, number>;
  onlineRates: Record<string, number>;
}

interface DrDrill {
  id: string;
  executedAt: string;
  region: string;
  replicationLagMinutes: number;
  measuredRtoMinutes: number;
  outcome: string;
}

/**
 * Observability & SLO surface (Phase G4). A read-only operator view of live model
 * usage + USD cost, the §37.2 online-evaluation rates, and the DR drill ledger.
 * `sla:read`-gated, reusing the same grant the API enforces. Metrics traces are
 * scraped from `/metrics` by the monitoring system; this is the human view of the
 * business-level signals.
 */
export default async function ObservabilityPage() {
  const session = await pageSession();
  if (!canDo(session, 'sla:read')) return <Forbidden permission="sla:read" />;

  const ai = await apiGetOrNull<AiTelemetry>('/v1/enterprise/ai/telemetry');
  const drills = (await apiGetOrNull<DrDrill[]>('/v1/enterprise/sla/dr-drills')) ?? [];

  return (
    <div className="stack">
      <PageHeader
        title="Observability & SLO"
        subtitle="Live model usage, cost, AI quality signals, and DR drill history (spec §35 / §37.2 / §33.4)."
      />

      <Card title="AI model usage & cost">
        {ai?.wired ? (
          <KeyValues
            data={{
              calls: ai.usage.calls,
              inputTokens: ai.usage.inputTokens,
              outputTokens: ai.usage.outputTokens,
              costUsd: ai.usage.costUsd,
              avgLatencyMs: ai.usage.calls > 0 ? Math.round(ai.usage.totalLatencyMs / ai.usage.calls) : 0,
            }}
          />
        ) : (
          <div className="empty">AI gateway not reporting (hermetic mock in this environment).</div>
        )}
      </Card>

      <Card title="AI online-evaluation rates (§37.2)">
        {ai ? <KeyValues data={ai.onlineRates} /> : <div className="empty">No signals yet.</div>}
      </Card>

      <Card title="Model cost by provider/model">
        {ai && ai.breakdown.length > 0 ? (
          <div className="table-wrap"><table>
            <thead>
              <tr>
                <th>Provider</th>
                <th>Model</th>
                <th>Calls</th>
                <th>Cost (USD)</th>
              </tr>
            </thead>
            <tbody>
              {ai.breakdown.map((b) => (
                <tr key={`${b.provider}:${b.model}`}>
                  <td>{b.provider}</td>
                  <td>{b.model}</td>
                  <td>{b.calls.toLocaleString()}</td>
                  <td>${b.costUsd.toFixed(4)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        ) : (
          <div className="empty">No model calls recorded yet.</div>
        )}
      </Card>

      <Card title="Disaster-recovery drills (§33.4)">
        {drills.length > 0 ? (
          <div className="table-wrap"><table>
            <thead>
              <tr>
                <th>Executed</th>
                <th>Region</th>
                <th>RPO (min)</th>
                <th>RTO (min)</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {drills.map((d) => (
                <tr key={d.id}>
                  <td>{new Date(d.executedAt).toLocaleString()}</td>
                  <td>{d.region}</td>
                  <td>{d.replicationLagMinutes}</td>
                  <td>{d.measuredRtoMinutes}</td>
                  <td>{d.outcome}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        ) : (
          <div className="empty">No DR drills recorded — posture is not_ready until the first game-day.</div>
        )}
      </Card>
    </div>
  );
}
