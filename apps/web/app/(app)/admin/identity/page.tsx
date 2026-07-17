import { PageHeader, Card, StatusChip, EmptyState, Chip } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api, apiGetOrNull } from '@/lib/server-api';
import { IdpConfig } from '@/components/IdpConfig';

export const dynamic = 'force-dynamic';

interface CustomRole {
  name: string;
  permissions: string[];
  derivedFrom?: string[];
}
interface ScimUser {
  externalId: string;
  email: string;
  roles: string[];
  active?: boolean;
}

export default async function IdentityPage() {
  const session = await pageSession();
  if (!canDo(session, 'identity:manage')) return <Forbidden permission="identity:manage" />;

  const [idp, roles, scimUsers] = await Promise.all([
    apiGetOrNull<{ protocol?: string; issuer?: string; signingAlg?: string }>('/v1/enterprise/identity/idp'),
    api<CustomRole[]>('/v1/enterprise/identity/roles'),
    canDo(session, 'scim:provision') ? api<ScimUser[]>('/v1/scim/v2/Users') : Promise.resolve<ScimUser[]>([]),
  ]);

  return (
    <div className="stack">
      <PageHeader title="Identity & SSO" subtitle="SSO configuration, custom RBAC roles, and SCIM provisioning (spec §8)." />

      <IdpConfig initial={idp} />

      <Card title={`Custom roles (${roles.length})`}>
        {roles.length === 0 ? (
          <EmptyState>No tenant-defined roles. Roles are bounded by the permissions of the roles they derive from.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Role</th>
                  <th>Derived from</th>
                  <th>Permissions</th>
                </tr>
              </thead>
              <tbody>
                {roles.map((r) => (
                  <tr key={r.name}>
                    <td>{r.name}</td>
                    <td className="muted">{(r.derivedFrom ?? []).join(', ') || '—'}</td>
                    <td className="wrap">
                      <div className="row">
                        {r.permissions.map((p) => (
                          <Chip key={p}>{p}</Chip>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {canDo(session, 'scim:provision') ? (
        <Card title={`SCIM users (${scimUsers.length})`}>
          {scimUsers.length === 0 ? (
            <EmptyState>No SCIM-provisioned users.</EmptyState>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>External ID</th>
                    <th>Email</th>
                    <th>Roles</th>
                    <th>State</th>
                  </tr>
                </thead>
                <tbody>
                  {scimUsers.map((u) => (
                    <tr key={u.externalId}>
                      <td className="mono">{u.externalId}</td>
                      <td>{u.email}</td>
                      <td>{u.roles.join(', ')}</td>
                      <td>
                        <StatusChip status={u.active === false ? 'deactivated' : 'active'} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}
    </div>
  );
}
