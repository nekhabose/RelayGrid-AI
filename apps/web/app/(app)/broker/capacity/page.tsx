import type { Carrier, TruckAvailability } from '@relaygrid/domain';
import { PageHeader } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api } from '@/lib/server-api';
import { CapacityManager } from '@/components/CapacityManager';

export const dynamic = 'force-dynamic';

export default async function CapacityPage() {
  const session = await pageSession();
  if (!canDo(session, 'availability:manage')) return <Forbidden permission="availability:manage" />;

  const [carriers, availability] = await Promise.all([
    api<Carrier[]>('/v1/carriers'),
    api<TruckAvailability[]>('/v1/availability'),
  ]);

  return (
    <div className="stack">
      <PageHeader
        title="Carriers & capacity"
        subtitle="Onboard carriers and post truck availability so loads become matchable."
      />
      <CapacityManager carriers={carriers} availability={availability} />
    </div>
  );
}
