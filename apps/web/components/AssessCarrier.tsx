'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Carrier } from '@relaygrid/domain';
import { callApi, type ClientError } from '@/lib/client-api';

/** Run a carrier verification (§23). Failing the operating-authority check opens
 *  a fraud case the analyst then decides — the exit-gate demonstration. */
export function AssessCarrier({ carriers }: { carriers: Carrier[] }) {
  const router = useRouter();
  const [carrierId, setCarrierId] = useState(carriers[0]?.id ?? '');
  const [authorityActive, setAuthorityActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  async function assess(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const result = await callApi<{ action?: string; caseId?: string }>('/v1/fraud/assessments', {
        body: {
          carrierId,
          verification: {
            mcVerified: true,
            dotVerified: true,
            authorityActive,
            insuranceValid: true,
            safetyRating: 'satisfactory',
            contactVerified: true,
            addressVerified: true,
            emailDomainAgeDays: 900,
            phoneOwnershipVerified: true,
            bankChangeRequested: false,
            factoringVerified: true,
          },
        },
      });
      setMsg({
        tone: 'success',
        text: result.caseId
          ? `Assessment complete → ${result.action}. Opened case ${result.caseId.slice(0, 10)} for review below.`
          : `Assessment complete → ${result.action}. No case opened.`,
      });
      router.refresh();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as ClientError).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={assess}>
      <h2>Assess a carrier</h2>
      {msg ? (
        <div className={`banner ${msg.tone}`} role="status">
          {msg.text}
        </div>
      ) : null}
      <div className="field">
        <label htmlFor="acarrier">Carrier</label>
        <select id="acarrier" value={carrierId} onChange={(e) => setCarrierId(e.target.value)} required>
          <option value="">Select a carrier…</option>
          {carriers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.legalName} (MC {c.mcNumber})
            </option>
          ))}
        </select>
      </div>
      <label className="row" style={{ marginBottom: 12 }}>
        <input type="checkbox" style={{ width: 'auto' }} checked={authorityActive} onChange={(e) => setAuthorityActive(e.target.checked)} />
        Operating authority active (uncheck to fail the check &amp; open a case)
      </label>
      <button className="btn primary" type="submit" disabled={busy || !carrierId}>
        {busy ? 'Assessing…' : 'Run assessment'}
      </button>
    </form>
  );
}
