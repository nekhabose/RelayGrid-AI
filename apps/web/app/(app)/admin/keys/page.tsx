import { PageHeader, Card } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { apiGetOrNull } from '@/lib/server-api';
import { KeyValues } from '@/components/KeyValues';
import { KeyManager } from '@/components/KeyManager';

export const dynamic = 'force-dynamic';

export default async function KeysPage() {
  const session = await pageSession();
  if (!canDo(session, 'keys:manage')) return <Forbidden permission="keys:manage" />;

  const ring = await apiGetOrNull<Record<string, unknown>>('/v1/enterprise/keys');

  return (
    <div className="stack">
      <PageHeader title="Encryption keys" subtitle="Customer-managed keys with authenticated envelope encryption (spec §32.1)." />
      {ring ? (
        <Card title="Key ring">
          <KeyValues data={ring} />
        </Card>
      ) : null}
      <KeyManager ring={ring} />
    </div>
  );
}
