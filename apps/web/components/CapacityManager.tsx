'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Carrier, TruckAvailability } from '@relaygrid/domain';
import { callApi, type ClientError } from '@/lib/client-api';
import { titleize } from '@/lib/format';

const HOUR = 3600_000;
const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString();

export function CapacityManager({ carriers, availability }: { carriers: Carrier[]; availability: TruckAvailability[] }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const [carrier, setCarrier] = useState({ legalName: 'Acme Trucking', mcNumber: String(100000 + Math.floor(Math.random() * 899999)), preferred: true });
  const [avail, setAvail] = useState({
    carrierId: carriers[0]?.id ?? '',
    equipment: 'dry_van',
    originCity: 'Chicago',
    originState: 'IL',
    lat: 41.9,
    lng: -87.7,
  });

  async function createCarrier(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await callApi('/v1/carriers', {
        body: {
          legalName: carrier.legalName,
          mcNumber: carrier.mcNumber,
          equipmentTypes: ['dry_van'],
          operatingStates: ['IL', 'TX'],
          preferred: carrier.preferred,
        },
        idempotencyKey: `web-carrier-${carrier.mcNumber}`,
      });
      setMsg({ tone: 'success', text: `Carrier ${carrier.legalName} created.` });
      router.refresh();
    } catch (err) {
      setMsg({ tone: 'error', text: (err as ClientError).message });
    } finally {
      setBusy(false);
    }
  }

  async function postAvailability(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await callApi('/v1/availability', {
        body: {
          carrierId: avail.carrierId,
          equipment: avail.equipment,
          originCity: avail.originCity,
          originState: avail.originState,
          lat: Number(avail.lat),
          lng: Number(avail.lng),
          availableFrom: isoIn(-HOUR),
          availableUntil: isoIn(48 * HOUR),
          postedAt: isoIn(-5 * 60_000),
          expiresAt: isoIn(6 * HOUR),
        },
        idempotencyKey: `web-avail-${avail.carrierId}-${Date.now()}`,
      });
      setMsg({ tone: 'success', text: 'Availability posted — the truck is now matchable.' });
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

      <div className="grid cols-2">
        <form className="card" onSubmit={createCarrier}>
          <h2>Add carrier</h2>
          <div className="field">
            <label htmlFor="cname">Legal name</label>
            <input id="cname" value={carrier.legalName} onChange={(e) => setCarrier({ ...carrier, legalName: e.target.value })} required />
          </div>
          <div className="field">
            <label htmlFor="cmc">MC number</label>
            <input id="cmc" value={carrier.mcNumber} onChange={(e) => setCarrier({ ...carrier, mcNumber: e.target.value })} required />
          </div>
          <label className="row" style={{ marginBottom: 12 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={carrier.preferred} onChange={(e) => setCarrier({ ...carrier, preferred: e.target.checked })} />
            Preferred carrier
          </label>
          <button className="btn primary" disabled={busy} type="submit">
            Create carrier
          </button>
        </form>

        <form className="card" onSubmit={postAvailability}>
          <h2>Post capacity</h2>
          <div className="field">
            <label htmlFor="acar">Carrier</label>
            <select id="acar" value={avail.carrierId} onChange={(e) => setAvail({ ...avail, carrierId: e.target.value })} required>
              <option value="">Select a carrier…</option>
              {carriers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.legalName} (MC {c.mcNumber})
                </option>
              ))}
            </select>
          </div>
          <div className="form-row">
            <div className="field">
              <label htmlFor="acity">Origin city</label>
              <input id="acity" value={avail.originCity} onChange={(e) => setAvail({ ...avail, originCity: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="astate">Origin state</label>
              <input id="astate" value={avail.originState} onChange={(e) => setAvail({ ...avail, originState: e.target.value })} maxLength={2} />
            </div>
          </div>
          <button className="btn primary" disabled={busy || !avail.carrierId} type="submit">
            Post availability
          </button>
        </form>
      </div>

      <section className="card">
        <h2>Active capacity</h2>
        {availability.length === 0 ? (
          <div className="empty">No active availability posted.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Carrier</th>
                  <th>Equipment</th>
                  <th>Origin</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {availability.map((a) => {
                  const c = carriers.find((x) => x.id === a.carrierId);
                  return (
                    <tr key={a.id}>
                      <td>{c ? c.legalName : a.carrierId.slice(0, 8)}</td>
                      <td>{titleize(a.equipment)}</td>
                      <td>
                        {a.originCity}, {a.originState}
                      </td>
                      <td>
                        <span className="chip success">{titleize(a.status)}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
