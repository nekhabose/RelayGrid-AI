import type { Carrier, FraudCase } from '@relaygrid/domain';
import { PageHeader, Card, StatusChip, EmptyState } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api } from '@/lib/server-api';
import { relativeTime, titleize } from '@/lib/format';
import { FraudDecision } from '@/components/FraudDecision';
import { AssessCarrier } from '@/components/AssessCarrier';

export const dynamic = 'force-dynamic';

export default async function FraudQueue() {
  const session = await pageSession();
  if (!canDo(session, 'fraud:review')) return <Forbidden permission="fraud:review" />;

  const [cases, carriers] = await Promise.all([
    api<FraudCase[]>('/v1/fraud/cases'),
    canDo(session, 'carriers:read') ? api<Carrier[]>('/v1/carriers') : Promise.resolve<Carrier[]>([]),
  ]);
  const open = cases.filter((c) => c.status === 'open' || c.status === 'needs_info');
  const closed = cases.filter((c) => c.status !== 'open' && c.status !== 'needs_info');

  return (
    <div className="stack">
      <PageHeader
        title="Fraud review queue"
        subtitle="Decide carrier-verification cases the risk engine escalated (spec §23.5)."
      />

      {carriers.length > 0 ? <AssessCarrier carriers={carriers} /> : null}

      <Card title={`Open cases (${open.length})`}>
        {open.length === 0 ? (
          <EmptyState>No open fraud cases. Run an assessment above to exercise the queue.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Case</th>
                  <th>Risk</th>
                  <th>Band</th>
                  <th>Recommended</th>
                  <th>Summary</th>
                  <th>Opened</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {open.map((c) => (
                  <tr key={c.id}>
                    <td className="mono">{c.id.slice(0, 10)}</td>
                    <td>{Math.round(c.riskScore * 100)}</td>
                    <td>
                      <StatusChip status={c.band} />
                    </td>
                    <td>
                      <StatusChip status={c.recommendedAction} />
                    </td>
                    <td className="wrap muted" style={{ maxWidth: 280 }}>
                      {c.riskSummary}
                    </td>
                    <td>{relativeTime(c.createdAt)}</td>
                    <td>
                      <FraudDecision caseId={c.id} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {closed.length > 0 ? (
        <Card title={`Decided (${closed.length})`}>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Case</th>
                  <th>Status</th>
                  <th>Decision</th>
                  <th>Notes</th>
                  <th>Decided</th>
                </tr>
              </thead>
              <tbody>
                {closed.map((c) => (
                  <tr key={c.id}>
                    <td className="mono">{c.id.slice(0, 10)}</td>
                    <td>
                      <StatusChip status={c.status} />
                    </td>
                    <td>{titleize(c.reviewerDecision ?? '—')}</td>
                    <td className="wrap muted">{c.reviewerNotes ?? '—'}</td>
                    <td>{relativeTime(c.decidedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
