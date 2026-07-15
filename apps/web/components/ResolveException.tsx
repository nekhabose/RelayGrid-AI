'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { callApi, type ClientError } from '@/lib/client-api';

/** Resolve or escalate an open tracking exception (§20.4). */
export function ResolveException({ caseId }: { caseId: string }) {
  const router = useRouter();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function act(status: 'resolved' | 'escalated') {
    setBusy(true);
    setError(null);
    try {
      await callApi(`/v1/shipments/exceptions/${caseId}/resolution`, {
        body: { status, resolution: note.trim() || undefined },
      });
      router.refresh();
    } catch (err) {
      setError((err as ClientError).message);
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ gap: 6 }}>
      {error ? (
        <div className="banner error" role="alert">
          {error}
        </div>
      ) : null}
      <input aria-label="Resolution note" placeholder="Resolution note" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="inline-actions">
        <button className="btn sm primary" disabled={busy} onClick={() => act('resolved')}>
          Resolve
        </button>
        <button className="btn sm" disabled={busy} onClick={() => act('escalated')}>
          Escalate
        </button>
      </div>
    </div>
  );
}
