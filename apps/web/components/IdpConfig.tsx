'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { callApi, type ClientError } from '@/lib/client-api';

/** Configure the tenant's SSO identity provider (§8). */
export function IdpConfig({
  initial,
}: {
  initial: { protocol?: string; issuer?: string; signingAlg?: string } | null;
}) {
  const router = useRouter();
  const [protocol, setProtocol] = useState(initial?.protocol ?? 'saml');
  const [issuer, setIssuer] = useState(initial?.issuer ?? 'https://idp.acme.com');
  const [domains, setDomains] = useState('acme.com');
  const [signingAlg, setSigningAlg] = useState(initial?.signingAlg ?? 'RS256');
  const [signingKey, setSigningKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const signingKeys = signingKey.trim() ? [signingKey.trim()] : [];
      await callApi('/v1/enterprise/identity/idp', {
        method: 'PUT',
        body: {
          protocol,
          issuer,
          enforcedDomains: domains.split(',').map((d) => d.trim()).filter(Boolean),
          attributeMappings: [{ attribute: 'groups', equals: 'dispatch', role: 'dispatcher' }],
          signingAlg,
          ...(signingKeys.length ? { signingKeys } : {}),
        },
      });
      setMsg({ tone: 'success', text: 'Identity provider configured.' });
      router.refresh();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as ClientError).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2>SSO identity provider</h2>
      {msg ? (
        <div className={`banner ${msg.tone}`} role="status">
          {msg.text}
        </div>
      ) : null}
      <div className="form-row">
        <div className="field">
          <label htmlFor="proto">Protocol</label>
          <select id="proto" value={protocol} onChange={(e) => setProtocol(e.target.value)}>
            <option value="saml">SAML</option>
            <option value="oidc">OIDC</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="issuer">Issuer</label>
          <input id="issuer" value={issuer} onChange={(e) => setIssuer(e.target.value)} required />
        </div>
      </div>
      <div className="field">
        <label htmlFor="domains">Enforced domains (comma-separated)</label>
        <input id="domains" value={domains} onChange={(e) => setDomains(e.target.value)} />
      </div>
      <div className="form-row">
        <div className="field">
          <label htmlFor="signingAlg">Assertion signing algorithm</label>
          <select id="signingAlg" value={signingAlg} onChange={(e) => setSigningAlg(e.target.value)}>
            <option value="RS256">RS256 (IdP certificate)</option>
            <option value="RS384">RS384</option>
            <option value="RS512">RS512</option>
            <option value="HS256">HS256 (shared secret)</option>
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor="signingKey">Signing public key (PEM) or shared secret</label>
        <textarea
          id="signingKey"
          rows={4}
          value={signingKey}
          onChange={(e) => setSigningKey(e.target.value)}
          placeholder={'-----BEGIN PUBLIC KEY-----\n…'}
        />
        <p className="hint">
          JIT provisioning verifies each SSO assertion signature against this key. Leave blank to keep the
          existing key.
        </p>
      </div>
      <button className="btn primary" disabled={busy} type="submit">
        Save IdP config
      </button>
    </form>
  );
}
