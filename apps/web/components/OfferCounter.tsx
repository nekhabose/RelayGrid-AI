'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { callApi, type ClientError } from '@/lib/client-api';
import { titleize } from '@/lib/format';

/** Carrier-initiated counter on an offer (§18). The domain decides accept /
 *  counter / escalate within the broker's authority — the UI just surfaces it. */
export function OfferCounter({ offerId }: { offerId: string }) {
  const router = useRouter();
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function counter(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await callApi<{ type?: string }>(`/v1/offers/${offerId}/counter`, {
        body: { carrierAskCents: Math.round(Number(ask) * 100) },
      });
      setOutcome(res.type ?? 'done');
      router.refresh();
    } catch (err) {
      setError((err as ClientError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="row" onSubmit={counter} style={{ gap: 6 }}>
      <input
        aria-label="Your ask (USD)"
        placeholder="Ask $"
        type="number"
        value={ask}
        onChange={(e) => setAsk(e.target.value)}
        style={{ maxWidth: 110 }}
        required
      />
      <button className="btn sm primary" disabled={busy} type="submit">
        Counter
      </button>
      {outcome ? <span className={`chip ${outcome === 'accept' ? 'success' : outcome === 'escalate' ? 'warn' : 'info'}`}>{titleize(outcome)}</span> : null}
      {error ? <span className="chip danger">{error}</span> : null}
    </form>
  );
}
