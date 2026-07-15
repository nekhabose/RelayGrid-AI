'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Persona } from '@/lib/personas';

/** Dev login: pick a persona (→ its RBAC roles) and sign in. In production this
 *  is replaced by the IdP redirect; the banner makes that explicit. */
export function LoginForm({ personas, devEnabled, next }: { personas: Persona[]; devEnabled: boolean; next?: string }) {
  const router = useRouter();
  const [selected, setSelected] = useState<string>(personas[0]?.id ?? '');
  const [tenantId, setTenantId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch('/api/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ persona: selected, tenantId: tenantId.trim() || undefined }),
      });
      const data = (await res.json()) as { redirectTo?: string; error?: string };
      if (!res.ok) {
        setError(data.error ?? 'Sign in failed');
        return;
      }
      router.push(next || data.redirectTo || '/');
      router.refresh();
    } catch {
      setError('Network error signing in');
    } finally {
      setBusy(false);
    }
  }

  if (!devEnabled) {
    return (
      <div className="banner info">
        Dev login is disabled in this environment. Authenticate through your identity provider (WorkOS / Auth0); it
        issues the JWT this console and the API verify.
      </div>
    );
  }

  return (
    <form onSubmit={submit} aria-label="Developer sign in">
      {error ? (
        <div className="banner error" role="alert">
          {error}
        </div>
      ) : null}
      <fieldset style={{ border: 'none', padding: 0, margin: '0 0 16px' }}>
        <legend className="field" style={{ fontWeight: 600, marginBottom: 8 }}>
          Choose a persona
        </legend>
        <div className="persona-grid" role="radiogroup" aria-label="Persona">
          {personas.map((p) => (
            <button
              type="button"
              key={p.id}
              className="persona-btn"
              role="radio"
              aria-checked={selected === p.id}
              aria-pressed={selected === p.id}
              onClick={() => setSelected(p.id)}
            >
              <strong>{p.label}</strong>
              <span>{p.blurb}</span>
            </button>
          ))}
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor="tenant">Tenant ID (optional)</label>
        <input
          id="tenant"
          value={tenantId}
          onChange={(e) => setTenantId(e.target.value)}
          placeholder="defaults to the demo tenant"
          className="mono"
        />
        <span className="hint">A UUID so RLS-backed Postgres works. Leave blank for the built-in demo tenant.</span>
      </div>
      <button type="submit" className="btn primary" disabled={busy || !selected} style={{ width: '100%' }}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
