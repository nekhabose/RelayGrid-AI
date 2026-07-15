import type { Carrier, Driver, Load } from '@relaygrid/domain';
import { PageHeader } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api } from '@/lib/server-api';
import { DriverManager } from '@/components/DriverManager';

export const dynamic = 'force-dynamic';

export default async function DriversPage() {
  const session = await pageSession();
  if (!canDo(session, 'drivers:manage')) return <Forbidden permission="drivers:manage" />;

  const [drivers, carriers, loads] = await Promise.all([
    api<Driver[]>('/v1/drivers'),
    canDo(session, 'carriers:read') ? api<Carrier[]>('/v1/carriers') : Promise.resolve<Carrier[]>([]),
    canDo(session, 'loads:read') ? api<Load[]>('/v1/loads') : Promise.resolve<Load[]>([]),
  ]);

  return (
    <div className="stack">
      <PageHeader title="Drivers" subtitle="Onboard drivers and assign eligible, consented, HOS-legal drivers (spec §10.4)." />
      <DriverManager carriers={carriers} drivers={drivers} loads={loads} />
    </div>
  );
}
