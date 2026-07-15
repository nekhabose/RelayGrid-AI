import Link from 'next/link';
import { permissionsForRoles } from '@relaygrid/domain';
import { PageHeader, Card, Chip, Definition, EmptyState } from '@/components/ui';
import { pageSession } from '@/lib/guard';
import { visibleNav } from '@/lib/nav';

export const dynamic = 'force-dynamic';

/** Always-accessible profile page. Any authenticated actor can reach it; it shows
 *  their identity, roles, granted permissions, and the surfaces they can open —
 *  the safe landing for roles (e.g. driver) with no dedicated console section. */
export default async function AccountPage() {
  const session = await pageSession();
  const permissions = permissionsForRoles(session.roles);
  const sections = visibleNav(session.roles);

  return (
    <div className="stack">
      <PageHeader title="Your account" subtitle="Identity, roles, and the surfaces your access grants." />
      <Card title="Identity">
        <Definition
          items={[
            ['User', session.userId],
            ['Tenant', <span key="t" className="mono">{session.tenantId}</span>],
            ['Roles', <div key="r" className="row">{session.roles.map((r) => <Chip key={r}>{r}</Chip>)}</div>],
          ]}
        />
      </Card>
      <Card title={`Permissions (${permissions.length})`}>
        {permissions.length === 0 ? (
          <EmptyState>No permissions granted.</EmptyState>
        ) : (
          <div className="row">
            {permissions.map((p) => (
              <Chip key={p}>{p}</Chip>
            ))}
          </div>
        )}
      </Card>
      <Card title="Your surfaces">
        {sections.length === 0 ? (
          <EmptyState>
            Your role has no console surfaces yet. Drivers act through the mobile check-in and document flows; ask an
            admin to broaden your role for portal access.
          </EmptyState>
        ) : (
          <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {sections.flatMap((s) =>
              s.items.map((i) => (
                <li key={i.href}>
                  <Link href={i.href}>
                    {s.title} · {i.label}
                  </Link>
                </li>
              )),
            )}
          </ul>
        )}
      </Card>
    </div>
  );
}
