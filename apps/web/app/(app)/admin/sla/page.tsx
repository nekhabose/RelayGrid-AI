import { PageHeader, Card } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { apiGetOrNull } from '@/lib/server-api';
import { KeyValues } from '@/components/KeyValues';
import { SlaManager } from '@/components/SlaManager';

export const dynamic = 'force-dynamic';

export default async function SlaPage() {
  const session = await pageSession();
  if (!canDo(session, 'sla:read')) return <Forbidden permission="sla:read" />;

  const sla = await apiGetOrNull<Record<string, unknown>>('/v1/enterprise/sla');

  return (
    <div className="stack">
      <PageHeader title="SLA & DR readiness" subtitle="Enterprise service levels and disaster-recovery posture (spec §33)." />
      {sla ? (
        <Card title="Current SLA">
          <KeyValues data={sla} />
        </Card>
      ) : null}
      <SlaManager hasSla={Boolean(sla)} />
    </div>
  );
}
