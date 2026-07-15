import type { EmailMessage } from '@relaygrid/domain';
import { PageHeader, Card, StatusChip, EmptyState } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api } from '@/lib/server-api';
import { relativeTime, titleize } from '@/lib/format';
import { EmailApproval } from '@/components/EmailApproval';

export const dynamic = 'force-dynamic';

export default async function EmailInbox() {
  const session = await pageSession();
  if (!canDo(session, 'email:manage')) return <Forbidden permission="email:manage" />;

  const [emails, awaiting] = await Promise.all([
    api<EmailMessage[]>('/v1/emails'),
    api<EmailMessage[]>('/v1/emails/awaiting-approval'),
  ]);
  const sorted = [...emails].sort((a, b) => (b.receivedAt ?? '').localeCompare(a.receivedAt ?? ''));

  return (
    <div className="stack">
      <PageHeader title="Email inbox" subtitle="Agent-triaged mail; money-adjacent replies wait for a human (spec §16)." />

      <Card title={`Awaiting your approval (${awaiting.length})`}>
        {awaiting.length === 0 ? (
          <EmptyState>No drafts held for approval.</EmptyState>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {awaiting.map((e) => (
              <li key={e.id} className="stack" style={{ padding: '10px 0', borderBottom: '1px solid var(--border)', gap: 6 }}>
                <div className="spread">
                  <strong>{e.subject}</strong>
                  <StatusChip status={e.status} />
                </div>
                <div className="muted">
                  {e.from} → {e.to.join(', ')}
                </div>
                {e.draftBody ? <div className="mono" style={{ background: 'var(--surface-2)', padding: 8, borderRadius: 6 }}>{e.draftBody}</div> : null}
                <EmailApproval emailId={e.id} />
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Recent mail">
        {sorted.length === 0 ? (
          <EmptyState>No email ingested yet.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Subject</th>
                  <th>Direction</th>
                  <th>From</th>
                  <th>Class</th>
                  <th>Status</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((e) => (
                  <tr key={e.id}>
                    <td className="wrap">{e.subject}</td>
                    <td>{titleize(e.direction)}</td>
                    <td className="muted">{e.from}</td>
                    <td>{e.classification ? <StatusChip status={e.classification} /> : '—'}</td>
                    <td>
                      <StatusChip status={e.status} />
                    </td>
                    <td>{relativeTime(e.receivedAt)}</td>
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
