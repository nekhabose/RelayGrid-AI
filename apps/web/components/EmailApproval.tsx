'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { callApi, type ClientError } from '@/lib/client-api';

/** Approve or discard an agent-drafted reply held for a human (§16 / §26.7). */
export function EmailApproval({ emailId }: { emailId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function act(send: boolean) {
    setBusy(true);
    setError(null);
    try {
      await callApi(`/v1/emails/${emailId}/approval`, { body: { send } });
      router.refresh();
    } catch (err) {
      setError((err as ClientError).message);
      setBusy(false);
    }
  }

  return (
    <div className="inline-actions">
      {error ? <span className="chip danger">{error}</span> : null}
      <button className="btn sm primary" disabled={busy} onClick={() => act(true)}>
        Approve & send
      </button>
      <button className="btn sm" disabled={busy} onClick={() => act(false)}>
        Discard
      </button>
    </div>
  );
}
