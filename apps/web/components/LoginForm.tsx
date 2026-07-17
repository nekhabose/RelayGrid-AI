'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import type { Persona } from '@/lib/personas';

/** Dev login: pick a persona (→ its RBAC roles) and sign in. In production this
 *  is replaced by the IdP redirect; the banner makes that explicit.
 *
 *  Redesigned for clarity: personas are compact tiles with a single animated
 *  highlight, the descriptive blurb is revealed only for the selected persona
 *  (progressive disclosure), and the advanced Tenant field is tucked behind a
 *  disclosure — so the default screen is clean rather than a wall of text. All
 *  behaviour (POST /api/session, tenant, error, next-redirect, a11y radiogroup)
 *  is unchanged. */
export function LoginForm({ personas, devEnabled, next }: { personas: Persona[]; devEnabled: boolean; next?: string }) {
  const router = useRouter();
  const [selected, setSelected] = useState<string>(personas[0]?.id ?? '');
  const [tenantId, setTenantId] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const active = personas.find((p) => p.id === selected);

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
    <MotionConfig reducedMotion="user">
      <form onSubmit={submit} aria-label="Developer sign in">
        {error ? (
          <div className="banner error" role="alert">
            {error}
          </div>
        ) : null}

        <div className="field-label" id="persona-label">
          Choose a persona
        </div>
        <div className="persona-tiles" role="radiogroup" aria-labelledby="persona-label">
          {personas.map((p) => {
            const on = selected === p.id;
            return (
              <button
                type="button"
                key={p.id}
                className={`persona-tile${on ? ' is-on' : ''}`}
                role="radio"
                aria-checked={on}
                onClick={() => setSelected(p.id)}
              >
                {on && <motion.span layoutId="persona-hl" className="persona-hl" transition={{ type: 'spring', stiffness: 500, damping: 34 }} />}
                <span className="persona-tile-label">{p.label}</span>
                <span className="persona-tile-check" aria-hidden>
                  {on ? '✓' : ''}
                </span>
              </button>
            );
          })}
        </div>

        {/* Blurb for the selected persona only — progressive disclosure. */}
        <div className="persona-desc" aria-live="polite">
          <AnimatePresence mode="wait">
            <motion.p
              key={active?.id ?? 'none'}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
            >
              {active?.blurb}
            </motion.p>
          </AnimatePresence>
        </div>

        {/* Advanced: tenant override, collapsed by default. */}
        <button
          type="button"
          className="disclosure"
          aria-expanded={advanced}
          aria-controls="advanced-panel"
          onClick={() => setAdvanced((v) => !v)}
        >
          <span className={`disclosure-caret${advanced ? ' is-open' : ''}`} aria-hidden>
            ›
          </span>
          Advanced options
        </button>
        <AnimatePresence initial={false}>
          {advanced && (
            <motion.div
              id="advanced-panel"
              className="disclosure-panel"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="field" style={{ paddingTop: 12 }}>
                <label htmlFor="tenant">Tenant ID</label>
                <input
                  id="tenant"
                  value={tenantId}
                  onChange={(e) => setTenantId(e.target.value)}
                  placeholder="defaults to the demo tenant"
                  className="mono"
                />
                <span className="hint">A UUID so RLS-backed Postgres works. Leave blank for the built-in demo tenant.</span>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <button type="submit" className="btn primary login-submit" disabled={busy || !selected}>
          {busy ? 'Signing in…' : active ? `Continue as ${active.label}` : 'Sign in'}
        </button>
      </form>
    </MotionConfig>
  );
}
