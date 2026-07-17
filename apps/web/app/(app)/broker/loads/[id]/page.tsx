import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Carrier, Load } from '@relaygrid/domain';
import { PageHeader, Card, StatusChip, Definition } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api, apiGetOrNull } from '@/lib/server-api';
import { money, titleize, timestamp } from '@/lib/format';
import { CoverLoad } from '@/components/CoverLoad';
import { AvailabilityCall } from '@/components/AvailabilityCall';

export const dynamic = 'force-dynamic';

export default async function LoadDetail({ params }: { params: Promise<{ id: string }> }) {
  const session = await pageSession();
  if (!canDo(session, 'loads:read')) return <Forbidden permission="loads:read" />;
  const { id } = await params;

  const load = await apiGetOrNull<Load>(`/v1/loads/${id}`);
  if (!load) notFound();

  const canCover = canDo(session, 'matching:run') && canDo(session, 'loads:book');
  const carriers = canCover ? await api<Carrier[]>('/v1/carriers') : [];

  return (
    <div className="stack">
      <PageHeader
        title={`Load ${load.reference}`}
        subtitle={`${load.pickup.city}, ${load.pickup.state} → ${load.delivery.city}, ${load.delivery.state}`}
        actions={
          <Link className="btn" href="/broker/loads">
            ← Load board
          </Link>
        }
      />

      <div className="grid cols-2">
        <Card title="Load details">
          <Definition
            items={[
              ['Status', <StatusChip key="s" status={load.status} />],
              ['Equipment', titleize(load.equipment)],
              ['Commodity', load.commodity],
              ['Weight', `${load.weightLbs.toLocaleString()} lbs`],
              ['Target rate', money(load.targetRate)],
              ['Max rate', money(load.maxRate)],
              ['Source', titleize(load.source)],
            ]}
          />
        </Card>
        <Card title="Windows">
          <Definition
            items={[
              ['Pickup', `${load.pickup.city}, ${load.pickup.state}`],
              ['Pickup window', `${timestamp(load.pickup.windowStart)} — ${timestamp(load.pickup.windowEnd)}`],
              ['Delivery', `${load.delivery.city}, ${load.delivery.state}`],
              ['Delivery window', `${timestamp(load.delivery.windowStart)} — ${timestamp(load.delivery.windowEnd)}`],
            ]}
          />
        </Card>
      </div>

      {canCover ? (
        <>
          <AvailabilityCall
            loadId={load.id}
            carriers={carriers.map((c) => ({ id: c.id, legalName: c.legalName, mcNumber: c.mcNumber }))}
          />
          <CoverLoad
            loadId={load.id}
            status={load.status}
            brokerName="RelayGrid"
            carriers={carriers.map((c) => ({ id: c.id, legalName: c.legalName, mcNumber: c.mcNumber }))}
          />
        </>
      ) : (
        <Card>
          <p className="muted">
            You can view this load, but covering it requires the <span className="mono">matching:run</span> and{' '}
            <span className="mono">loads:book</span> permissions.
          </p>
        </Card>
      )}
    </div>
  );
}
