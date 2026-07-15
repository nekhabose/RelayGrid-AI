'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Carrier, Driver, Load } from '@relaygrid/domain';
import { callApi, type ClientError } from '@/lib/client-api';
import { titleize } from '@/lib/format';

export function DriverManager({ carriers, drivers, loads }: { carriers: Carrier[]; drivers: Driver[]; loads: Load[] }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    carrierId: carriers[0]?.id ?? '',
    name: 'Jordan Rivera',
    phone: '+13125550123',
    licenseState: 'IL',
    verified: true,
    trackingConsent: true,
  });
  const [assign, setAssign] = useState<Record<string, string>>({});

  async function createDriver(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await callApi('/v1/drivers', {
        body: {
          carrierId: form.carrierId,
          name: form.name,
          phone: form.phone,
          licenseState: form.licenseState,
          licenseVerificationStatus: form.verified ? 'verified' : 'unverified',
          trackingConsent: form.trackingConsent,
        },
        idempotencyKey: `web-driver-${form.phone}`,
      });
      setMsg({ tone: 'success', text: `Driver ${form.name} onboarded.` });
      router.refresh();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as ClientError).message });
    } finally {
      setBusy(false);
    }
  }

  async function assignDriver(driver: Driver) {
    const loadId = assign[driver.id];
    if (!loadId) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await callApi<{ assigned?: boolean }>(`/v1/drivers/${driver.id}/assignment`, {
        body: { carrierId: driver.carrierId, loadId, truckId: `truck-${driver.id.slice(0, 4)}` },
      });
      setMsg(
        res.assigned
          ? { tone: 'success', text: `${driver.name} assigned.` }
          : { tone: 'error', text: `${driver.name} not eligible — routed to a review (verify license + consent).` },
      );
      router.refresh();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as ClientError).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      {msg ? (
        <div className={`banner ${msg.tone}`} role="status">
          {msg.text}
        </div>
      ) : null}

      <form className="card" onSubmit={createDriver}>
        <h2>Onboard driver</h2>
        <div className="form-row">
          <div className="field">
            <label htmlFor="dcar">Carrier</label>
            <select id="dcar" value={form.carrierId} onChange={(e) => setForm({ ...form, carrierId: e.target.value })} required>
              <option value="">Select…</option>
              {carriers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.legalName}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="dname">Name</label>
            <input id="dname" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          </div>
        </div>
        <div className="form-row">
          <div className="field">
            <label htmlFor="dphone">Phone</label>
            <input id="dphone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="dls">License state</label>
            <input id="dls" value={form.licenseState} onChange={(e) => setForm({ ...form, licenseState: e.target.value })} maxLength={2} />
          </div>
        </div>
        <div className="row" style={{ marginBottom: 12, gap: 18 }}>
          <label className="row">
            <input type="checkbox" style={{ width: 'auto' }} checked={form.verified} onChange={(e) => setForm({ ...form, verified: e.target.checked })} /> License verified
          </label>
          <label className="row">
            <input type="checkbox" style={{ width: 'auto' }} checked={form.trackingConsent} onChange={(e) => setForm({ ...form, trackingConsent: e.target.checked })} /> Tracking consent
          </label>
        </div>
        <button className="btn primary" disabled={busy || !form.carrierId} type="submit">
          Onboard driver
        </button>
      </form>

      <section className="card">
        <h2>Drivers</h2>
        {drivers.length === 0 ? (
          <div className="empty">No drivers yet.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>License</th>
                  <th>Consent</th>
                  <th>Assigned</th>
                  <th>Assign to load</th>
                </tr>
              </thead>
              <tbody>
                {drivers.map((d) => (
                  <tr key={d.id}>
                    <td>{d.name}</td>
                    <td>
                      <span className={`chip ${d.licenseVerificationStatus === 'verified' ? 'success' : 'warn'}`}>
                        {titleize(d.licenseVerificationStatus)}
                      </span>
                    </td>
                    <td>{d.trackingConsent ? '✓' : '—'}</td>
                    <td>{d.assignedTruckId ? <span className="chip success">Assigned</span> : <span className="chip">Idle</span>}</td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        <select
                          aria-label={`Assign ${d.name} to load`}
                          value={assign[d.id] ?? ''}
                          onChange={(e) => setAssign({ ...assign, [d.id]: e.target.value })}
                          style={{ maxWidth: 170 }}
                        >
                          <option value="">Load…</option>
                          {loads.map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.reference}
                            </option>
                          ))}
                        </select>
                        <button className="btn sm" disabled={busy || !assign[d.id]} onClick={() => assignDriver(d)}>
                          Assign
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
