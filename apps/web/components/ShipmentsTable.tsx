import type { Shipment } from '@relaygrid/domain';
import { StatusChip, EmptyState } from '@/components/ui';
import { relativeTime } from '@/lib/format';

/** Read-only shipment list shared by the carrier portal and ops console. */
export function ShipmentsTable({ shipments }: { shipments: Shipment[] }) {
  if (shipments.length === 0) return <EmptyState>No shipments in flight.</EmptyState>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Shipment</th>
            <th>Status</th>
            <th>Last location</th>
            <th>ETA</th>
            <th>Tracking</th>
            <th>Updated</th>
          </tr>
        </thead>
        <tbody>
          {shipments.map((s) => (
            <tr key={s.id}>
              <td className="mono">{s.id.slice(0, 10)}</td>
              <td>
                <StatusChip status={s.status} />
              </td>
              <td>{s.lastKnownLocationName ?? '—'}</td>
              <td>{s.eta ? relativeTime(s.eta) : '—'}</td>
              <td>{s.trackingActive ? <span className="chip success">Active</span> : <span className="chip warn">Stale</span>}</td>
              <td>{relativeTime(s.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
