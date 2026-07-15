'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { callApi, type ClientError } from '@/lib/client-api';

/** Register a connector (§25 / §45.6). */
export function IntegrationRegister() {
  const router = useRouter();
  const [category, setCategory] = useState('tms');
  const [provider, setProvider] = useState('AcmeTMS');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await callApi('/v1/integrations', { body: { category, provider, mappingConfig: { V: 'dry_van' } } });
      setMsg({ tone: 'success', text: `${provider} connector registered.` });
      router.refresh();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as ClientError).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2>Register connector</h2>
      {msg ? (
        <div className={`banner ${msg.tone}`} role="status">
          {msg.text}
        </div>
      ) : null}
      <div className="form-row">
        <div className="field">
          <label htmlFor="icat">Category</label>
          <select id="icat" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="tms">TMS</option>
            <option value="telematics">Telematics</option>
            <option value="load_board">Load board</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="iprov">Provider</label>
          <input id="iprov" value={provider} onChange={(e) => setProvider(e.target.value)} required />
        </div>
      </div>
      <button className="btn primary" disabled={busy} type="submit">
        Register
      </button>
    </form>
  );
}
