import { PageHeader, Card } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { EdiIngest } from '@/components/EdiIngest';

export default async function EdiPage() {
  const session = await pageSession();
  if (!canDo(session, 'edi:process')) return <Forbidden permission="edi:process" />;
  return (
    <div className="stack">
      <PageHeader title="EDI" subtitle="Ingest ANSI X12 interchanges: 204 → load, 214 → status (spec §25)." />
      <Card>
        <p className="muted">
          A <strong>204</strong> motor-carrier load tender creates a mirrored load; a <strong>214</strong> shipment-status
          message maps a carrier status code to a shipment status. Redelivery of the same interchange is idempotent — no
          duplicate load.
        </p>
      </Card>
      <EdiIngest />
    </div>
  );
}
