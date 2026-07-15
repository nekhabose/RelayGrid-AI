import type { Shipment } from '@relaygrid/domain';
import { PageHeader, Card } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api } from '@/lib/server-api';
import { ShipmentsTable } from '@/components/ShipmentsTable';

export const dynamic = 'force-dynamic';

export default async function CarrierTracking() {
  const session = await pageSession();
  if (!canDo(session, 'tracking:read')) return <Forbidden permission="tracking:read" />;
  const shipments = await api<Shipment[]>('/v1/shipments');
  return (
    <div className="stack">
      <PageHeader title="Tracking" subtitle="Booked shipments from dispatch to proof of delivery (spec §20)." />
      <Card>
        <ShipmentsTable shipments={shipments} />
      </Card>
    </div>
  );
}
