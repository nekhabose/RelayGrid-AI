import Link from 'next/link';
import { PageHeader, Stat, Card } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api } from '@/lib/server-api';
import type { CarrierDashboard } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default async function CarrierHome() {
  const session = await pageSession();
  if (!canDo(session, 'carrier_portal:read')) return <Forbidden permission="carrier_portal:read" />;

  const d = await api<CarrierDashboard>('/v1/dashboard/carrier');

  return (
    <div className="stack">
      <PageHeader title="Carrier portal" subtitle="Your trucks, offers, drivers, and loads in motion (spec §41.2)." />
      <div className="grid cols-3">
        <Stat value={d.availableTrucks} label="Available trucks" />
        <Stat value={d.recommendedLoads} label="Recommended loads" />
        <Stat value={d.offers} label="Open offers" />
        <Stat value={d.activeNegotiations} label="Negotiating" />
        <Stat value={d.driverAssignments} label="Driver assignments" />
        <Stat value={d.activeTracking} label="In transit" />
      </div>
      <div className="grid cols-3">
        <Card title="Negotiate">
          <p className="muted">Review and counter broker offers.</p>
          <Link className="btn" href="/carrier/offers">
            Offers & negotiation
          </Link>
        </Card>
        <Card title="Drivers">
          <p className="muted">Assign eligible, consented, HOS-legal drivers.</p>
          <Link className="btn" href="/carrier/drivers">
            Manage drivers
          </Link>
        </Card>
        <Card title="Tracking">
          <p className="muted">Follow booked shipments to delivery.</p>
          <Link className="btn" href="/carrier/tracking">
            View tracking
          </Link>
        </Card>
      </div>
    </div>
  );
}
