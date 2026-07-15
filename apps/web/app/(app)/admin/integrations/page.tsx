import { PageHeader, Card, StatusChip, EmptyState } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api } from '@/lib/server-api';
import { titleize } from '@/lib/format';
import { IntegrationRegister } from '@/components/IntegrationRegister';

export const dynamic = 'force-dynamic';

interface Integration {
  id: string;
  category: string;
  provider: string;
  enabled?: boolean;
  status?: string;
}

export default async function IntegrationsPage() {
  const session = await pageSession();
  if (!canDo(session, 'integrations:manage')) return <Forbidden permission="integrations:manage" />;

  const integrations = await api<Integration[]>('/v1/integrations');

  return (
    <div className="stack">
      <PageHeader title="Integrations" subtitle="External connectors: TMS, telematics, and load boards (spec §25)." />
      <IntegrationRegister />
      <Card title={`Registered connectors (${integrations.length})`}>
        {integrations.length === 0 ? (
          <EmptyState>No connectors registered yet.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Provider</th>
                  <th>Category</th>
                  <th>Status</th>
                  <th>ID</th>
                </tr>
              </thead>
              <tbody>
                {integrations.map((i) => (
                  <tr key={i.id}>
                    <td>{i.provider}</td>
                    <td>{titleize(i.category)}</td>
                    <td>
                      <StatusChip status={i.status ?? (i.enabled ? 'enabled' : 'registered')} />
                    </td>
                    <td className="mono">{i.id.slice(0, 10)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
