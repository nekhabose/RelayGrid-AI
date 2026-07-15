import { PageHeader, Card, EmptyState } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api } from '@/lib/server-api';
import { KeyValues } from '@/components/KeyValues';

export const dynamic = 'force-dynamic';

export default async function AuditReport() {
  const session = await pageSession();
  if (!canDo(session, 'audit:report')) return <Forbidden permission="audit:report" />;

  const [report, anomalies] = await Promise.all([
    api<Record<string, unknown>>('/v1/enterprise/audit/report'),
    api<Array<Record<string, unknown>>>('/v1/enterprise/audit/anomalies'),
  ]);

  return (
    <div className="stack">
      <PageHeader title="Audit & compliance reporting" subtitle="Aggregate access outcomes and anomalies (spec §8.6)." />
      <Card title="Compliance report">
        <KeyValues data={report} />
      </Card>
      <Card title={`Anomalies (${anomalies.length})`}>
        {anomalies.length === 0 ? (
          <EmptyState>No anomalies detected in the audit stream.</EmptyState>
        ) : (
          <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {anomalies.map((a, i) => (
              <li key={i} className="card" style={{ boxShadow: 'none' }}>
                <KeyValues data={a} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
