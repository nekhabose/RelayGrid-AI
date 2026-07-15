import Link from 'next/link';
import type { Load } from '@relaygrid/domain';
import { PageHeader, Card, StatusChip, EmptyState } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api } from '@/lib/server-api';
import { money, titleize } from '@/lib/format';

export const dynamic = 'force-dynamic';

export default async function LoadBoard() {
  const session = await pageSession();
  if (!canDo(session, 'loads:read')) return <Forbidden permission="loads:read" />;

  const loads = await api<Load[]>('/v1/loads');
  const sorted = [...loads].sort((a, b) => a.reference.localeCompare(b.reference));

  return (
    <div className="stack">
      <PageHeader
        title="Load board"
        subtitle={`${loads.length} load${loads.length === 1 ? '' : 's'} in this tenant.`}
        actions={
          <Link className="btn primary" href="/broker/loads/new">
            + New load
          </Link>
        }
      />
      <Card>
        {sorted.length === 0 ? (
          <EmptyState>
            No loads yet. <Link href="/broker/loads/new">Create your first load</Link> to start covering freight.
          </EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Reference</th>
                  <th>Status</th>
                  <th>Equipment</th>
                  <th>Lane</th>
                  <th>Target</th>
                  <th>Max</th>
                  <th>Source</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((l) => (
                  <tr key={l.id}>
                    <td className="mono">{l.reference}</td>
                    <td>
                      <StatusChip status={l.status} />
                    </td>
                    <td>{titleize(l.equipment)}</td>
                    <td>
                      {l.pickup.state} → {l.delivery.state}
                    </td>
                    <td>{money(l.targetRate)}</td>
                    <td>{money(l.maxRate)}</td>
                    <td>{titleize(l.source)}</td>
                    <td>
                      <Link className="btn sm" href={`/broker/loads/${l.id}`}>
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
