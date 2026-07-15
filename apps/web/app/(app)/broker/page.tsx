import Link from 'next/link';
import { PageHeader, Stat, Card, StatusChip, EmptyState } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api } from '@/lib/server-api';
import { relativeTime, titleize } from '@/lib/format';
import type { ActivityItem, DashboardSummary } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default async function BrokerDashboard() {
  const session = await pageSession();
  if (!canDo(session, 'loads:read')) return <Forbidden permission="loads:read" />;

  const [summary, activity] = await Promise.all([
    api<DashboardSummary>('/v1/dashboard'),
    api<ActivityItem[]>('/v1/dashboard/activity?limit=12'),
  ]);

  return (
    <div className="stack">
      <PageHeader
        title="Broker dashboard"
        subtitle="Live coverage posture across the tenant (spec §41.1)."
        actions={
          <Link className="btn primary" href="/broker/loads/new">
            + New load
          </Link>
        }
      />

      <div className="grid cols-4">
        <Stat value={summary.totalLoads} label="Total loads" />
        <Stat value={summary.openLoads} label="Uncovered" />
        <Stat value={summary.activeCampaigns} label="Active campaigns" />
        <Stat value={summary.bookedLoads} label="Booked" />
      </div>
      <div className="grid cols-4">
        <Stat value={summary.pendingApprovals} label="Pending approvals" />
        <Stat value={summary.activeShipments} label="Active shipments" />
        <Stat value={summary.openExceptions} label="Open exceptions" />
        <Stat value={summary.openFraudCases} label="Open fraud cases" />
      </div>

      <div className="grid cols-2">
        <Card
          title="Uncovered loads"
          actions={
            <Link className="btn sm" href="/broker/loads">
              View load board
            </Link>
          }
        >
          {summary.uncovered.length === 0 ? (
            <EmptyState>No uncovered loads — everything is in motion.</EmptyState>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Reference</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {summary.uncovered.map((l) => (
                    <tr key={l.id}>
                      <td className="mono">{l.reference}</td>
                      <td>
                        <StatusChip status={l.status} />
                      </td>
                      <td>
                        <Link className="btn sm" href={`/broker/loads/${l.id}`}>
                          Cover
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title="Agent activity" actions={<span className="muted">autonomous actions</span>}>
          {activity.length === 0 ? (
            <EmptyState>No autonomous activity yet.</EmptyState>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {activity.map((a, i) => (
                <li key={i} className="spread" style={{ padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
                  <span>
                    <strong>{titleize(a.action)}</strong>{' '}
                    <span className="muted">
                      {a.resourceType} {a.resourceId ? a.resourceId.slice(0, 8) : ''}
                    </span>
                  </span>
                  <span className="row">
                    <StatusChip status={a.outcome} />
                    <span className="muted">{relativeTime(a.occurredAt)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
