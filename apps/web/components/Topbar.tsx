'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** Shows who is signed in (and the tenant) with a logout control. */
export function Topbar({ userId, tenantId, roles }: { userId: string; tenantId: string; roles: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function logout() {
    setBusy(true);
    await fetch('/api/session', { method: 'DELETE' });
    router.push('/login');
    router.refresh();
  }

  return (
    <header className="topbar">
      <div className="who">
        <strong style={{ color: 'var(--text)' }}>{userId}</strong>
        <span className="chip">{roles.join(', ') || 'no roles'}</span>
        <span className="mono" title="Tenant">
          tenant {tenantId.slice(0, 8)}
        </span>
      </div>
      <button className="btn sm" onClick={logout} disabled={busy} aria-label="Sign out">
        {busy ? 'Signing out…' : 'Sign out'}
      </button>
    </header>
  );
}
