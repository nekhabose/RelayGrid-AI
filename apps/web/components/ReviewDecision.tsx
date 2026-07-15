'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { callApi, type ClientError } from '@/lib/client-api';

/** Approve / reject a human-in-the-loop review (§24.3). A rate_approval review
 *  can carry the operator-approved rate. */
export function ReviewDecision({ reviewId, showRate }: { reviewId: string; showRate: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [rate, setRate] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function decide(approve: boolean) {
    setBusy(true);
    setError(null);
    try {
      const body: { approve: boolean; approvedRateUsd?: number } = { approve };
      if (approve && showRate && rate.trim()) body.approvedRateUsd = Number(rate);
      await callApi(`/v1/reviews/${reviewId}/decision`, { body });
      router.refresh();
    } catch (err) {
      setError((err as ClientError).message);
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ gap: 8 }}>
      {error ? (
        <div className="banner error" role="alert">
          {error}
        </div>
      ) : null}
      {showRate ? (
        <input
          aria-label="Approved rate (USD)"
          placeholder="Approved rate (USD)"
          value={rate}
          onChange={(e) => setRate(e.target.value)}
          type="number"
          style={{ maxWidth: 180 }}
        />
      ) : null}
      <div className="inline-actions">
        <button className="btn sm primary" onClick={() => decide(true)} disabled={busy}>
          Approve
        </button>
        <button className="btn sm danger" onClick={() => decide(false)} disabled={busy}>
          Reject
        </button>
      </div>
    </div>
  );
}
