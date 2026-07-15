'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { callApi, type ClientError } from '@/lib/client-api';

/** Customer-managed encryption keys (§32.1): configure a key ring and exercise
 *  the encrypt → decrypt round-trip and rotation. */
export function KeyManager({ ring }: { ring: Record<string, unknown> | null }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [plaintext, setPlaintext] = useState('routing-number-0099');
  const [cipher, setCipher] = useState<{ ciphertext: string; keyVersion: number } | null>(null);
  const [decrypted, setDecrypted] = useState<string | null>(null);

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setMsg(null);
    try {
      return await fn();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as ClientError).message });
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  async function configure() {
    await run(async () => {
      await callApi('/v1/enterprise/keys', { body: { provider: 'mock', kekRef: 'arn:mock:kek/1' } });
      setMsg({ tone: 'success', text: 'Key ring configured.' });
      router.refresh();
    });
  }
  async function encrypt() {
    const res = await run(() => callApi<{ ciphertext: string; keyVersion: number }>('/v1/enterprise/keys/encryption', { body: { plaintext } }));
    if (res) {
      setCipher(res);
      setDecrypted(null);
      setMsg({ tone: 'success', text: `Encrypted under key v${res.keyVersion}.` });
    }
  }
  async function decrypt() {
    if (!cipher) return;
    const res = await run(() => callApi<{ plaintext: string }>('/v1/enterprise/keys/decryption', { body: cipher }));
    if (res) {
      setDecrypted(res.plaintext);
      setMsg({ tone: 'success', text: 'Round-trip verified.' });
    }
  }
  async function rotate() {
    const res = await run(() => callApi<{ activeVersion: number }>('/v1/enterprise/keys/rotation', { body: {} }));
    if (res) {
      setMsg({ tone: 'success', text: `Rotated — active key is now v${res.activeVersion}. Old ciphertext still decrypts.` });
      router.refresh();
    }
  }

  return (
    <div className="stack">
      {msg ? (
        <div className={`banner ${msg.tone}`} role="status">
          {msg.text}
        </div>
      ) : null}

      {!ring ? (
        <div className="card">
          <h2>Configure key ring</h2>
          <p className="muted">No customer-managed key ring yet. Configure one to encrypt tenant secrets under your KEK.</p>
          <button className="btn primary" onClick={configure} disabled={busy}>
            Configure key ring
          </button>
        </div>
      ) : (
        <div className="card">
          <h2>Envelope encryption</h2>
          <div className="field">
            <label htmlFor="pt">Plaintext</label>
            <input id="pt" value={plaintext} onChange={(e) => setPlaintext(e.target.value)} className="mono" />
          </div>
          <div className="inline-actions" style={{ marginBottom: 12 }}>
            <button className="btn primary" onClick={encrypt} disabled={busy}>
              Encrypt
            </button>
            <button className="btn" onClick={decrypt} disabled={busy || !cipher}>
              Decrypt
            </button>
            <button className="btn" onClick={rotate} disabled={busy}>
              Rotate key
            </button>
          </div>
          {cipher ? (
            <p className="mono" style={{ wordBreak: 'break-all' }}>
              <strong>v{cipher.keyVersion}</strong> · {cipher.ciphertext.slice(0, 72)}
              {cipher.ciphertext.length > 72 ? '…' : ''}
            </p>
          ) : null}
          {decrypted ? (
            <p>
              Decrypted → <span className="mono">{decrypted}</span>
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
