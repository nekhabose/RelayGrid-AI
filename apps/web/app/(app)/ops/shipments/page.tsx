import type { ExceptionCase, Shipment } from '@relaygrid/domain';
import { PageHeader, Card, StatusChip, EmptyState, Chip } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api } from '@/lib/server-api';
import { relativeTime, titleize } from '@/lib/format';
import { ShipmentsTable } from '@/components/ShipmentsTable';
import { ResolveException } from '@/components/ResolveException';

export const dynamic = 'force-dynamic';

export default async function OpsShipments() {
  const session = await pageSession();
  if (!canDo(session, 'tracking:read')) return <Forbidden permission="tracking:read" />;

  const [shipments, exceptions] = await Promise.all([
    api<Shipment[]>('/v1/shipments'),
    api<ExceptionCase[]>('/v1/shipments/exceptions?status=open'),
  ]);
  const canResolve = canDo(session, 'tracking:manage');

  return (
    <div className="stack">
      <PageHeader title="Shipments & exceptions" subtitle="Live tracking and the exception timeline (spec §20)." />

      <Card title={`Open exceptions (${exceptions.length})`}>
        {exceptions.length === 0 ? (
          <EmptyState>No open exceptions — every shipment is on plan.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Severity</th>
                  <th>Reason</th>
                  <th>Recommended</th>
                  <th>Detected</th>
                  {canResolve ? <th>Action</th> : null}
                </tr>
              </thead>
              <tbody>
                {exceptions.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <StatusChip status={e.type} />
                    </td>
                    <td>
                      <StatusChip status={e.severity} />
                    </td>
                    <td className="wrap muted" style={{ maxWidth: 260 }}>
                      {e.reason}
                    </td>
                    <td className="wrap">
                      <div className="row">
                        {(e.recommendedActions ?? []).map((a, i) => (
                          <Chip key={i} tone="info">
                            {titleize(String(a))}
                          </Chip>
                        ))}
                      </div>
                    </td>
                    <td>{relativeTime(e.detectedAt)}</td>
                    {canResolve ? (
                      <td>
                        <ResolveException caseId={e.id} />
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Shipments">
        <ShipmentsTable shipments={shipments} />
      </Card>
    </div>
  );
}
