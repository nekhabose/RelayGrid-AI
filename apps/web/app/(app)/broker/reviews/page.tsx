import { PageHeader, Card, StatusChip, EmptyState, Chip } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api } from '@/lib/server-api';
import { relativeTime, titleize } from '@/lib/format';
import { ReviewDecision } from '@/components/ReviewDecision';
import type { ReviewItem } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default async function ReviewsQueue() {
  const session = await pageSession();
  if (!canDo(session, 'reviews:decide')) return <Forbidden permission="reviews:decide" />;

  const reviews = await api<ReviewItem[]>('/v1/reviews?status=pending');

  return (
    <div className="stack">
      <PageHeader
        title="Approval queue"
        subtitle="Human-in-the-loop decisions the autonomous agent escalated (spec §24.3)."
      />
      <Card>
        {reviews.length === 0 ? (
          <EmptyState>Nothing awaiting approval — the agent is operating within its authority.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Kind</th>
                  <th>Load</th>
                  <th>Triggers</th>
                  <th>Requested</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {reviews.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <StatusChip status={r.kind} />
                    </td>
                    <td className="mono">{r.loadId ? r.loadId.slice(0, 10) : '—'}</td>
                    <td className="wrap">
                      <div className="row">
                        {(r.triggers ?? []).map((t, i) => (
                          <Chip key={i} tone="warn">
                            {titleize(t)}
                          </Chip>
                        ))}
                      </div>
                    </td>
                    <td>{relativeTime(r.requestedAt)}</td>
                    <td>
                      <ReviewDecision reviewId={r.id} showRate={r.kind === 'rate_approval'} />
                    </td>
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
