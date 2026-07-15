'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { callApi, type ClientError } from '@/lib/client-api';

/** Decide an open fraud case (§23.5): clear, block, or request more info. */
export function FraudDecision({ caseId }: { caseId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: 'clear' | 'block' | 'request_info') {
    setBusy(decision);
    setError(null);
    try {
      await callApi(`/v1/fraud/cases/${caseId}/decision`, { body: { decision, notes: notes.trim() || undefined } });
      router.refresh();
    } catch (err) {
      setError((err as ClientError).message);
      setBusy(null);
    }
  }

  return (
    <div className="stack" style={{ gap: 8 }}>
      {error ? (
        <div className="banner error" role="alert">
          {error}
        </div>
      ) : null}
      <input aria-label="Decision notes" placeholder="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />
      <div className="inline-actions">
        <button className="btn sm danger" onClick={() => decide('block')} disabled={busy !== null}>
          Block
        </button>
        <button className="btn sm primary" onClick={() => decide('clear')} disabled={busy !== null}>
          Clear
        </button>
        <button className="btn sm" onClick={() => decide('request_info')} disabled={busy !== null}>
          Request info
        </button>
      </div>
    </div>
  );
}
