import type { CarrierOffer } from '@relaygrid/domain';
import { PageHeader, Card, StatusChip, EmptyState } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { api } from '@/lib/server-api';
import { relativeTime, usdCents } from '@/lib/format';
import { OfferCounter } from '@/components/OfferCounter';

export const dynamic = 'force-dynamic';

export default async function OffersPage() {
  const session = await pageSession();
  if (!canDo(session, 'negotiation:manage')) return <Forbidden permission="negotiation:manage" />;

  const offers = await api<CarrierOffer[]>('/v1/offers');
  const sorted = [...offers].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));

  return (
    <div className="stack">
      <PageHeader title="Offers & negotiation" subtitle="Broker offers on your capacity — counter within the lane (spec §18)." />
      <Card>
        {sorted.length === 0 ? (
          <EmptyState>No offers yet. Offers appear here when a broker sends one to your trucks.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Offer</th>
                  <th>Channel</th>
                  <th>Offered</th>
                  <th>Last ask</th>
                  <th>Status</th>
                  <th>Sent</th>
                  <th>Counter</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((o) => (
                  <tr key={o.id}>
                    <td className="mono">{o.id.slice(0, 10)}</td>
                    <td>{o.channel}</td>
                    <td>{usdCents(o.offeredRateCents)}</td>
                    <td>{o.lastCarrierAskCents != null ? usdCents(o.lastCarrierAskCents) : '—'}</td>
                    <td>
                      <StatusChip status={o.status} />
                    </td>
                    <td>{relativeTime(o.createdAt)}</td>
                    <td>
                      {['accepted', 'declined', 'expired'].includes(o.status) ? (
                        <span className="muted">closed</span>
                      ) : (
                        <OfferCounter offerId={o.id} />
                      )}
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
