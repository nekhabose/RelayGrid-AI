'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { callApi, type ClientError } from '@/lib/client-api';

/** Create a load (POST /v1/loads). Prefilled with a coverable Chicago→Dallas
 *  dry-van lane so a broker can create-and-cover in a few clicks. */
function isoIn(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}
const HOUR = 3600_000;

export function NewLoadForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    reference: `WEB-${Math.floor(Date.now() / 1000) % 100000}`,
    equipment: 'dry_van',
    commodity: 'palletized freight',
    weightLbs: 40000,
    pickupCity: 'Chicago',
    pickupState: 'IL',
    pickupLat: 41.85,
    pickupLng: -87.65,
    deliveryCity: 'Dallas',
    deliveryState: 'TX',
    deliveryLat: 32.78,
    deliveryLng: -96.8,
    targetRateUsd: 1800,
    maxRateUsd: 2400,
  });

  function set<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const body = {
        reference: form.reference,
        equipment: form.equipment,
        commodity: form.commodity,
        weightLbs: Number(form.weightLbs),
        pickup: {
          city: form.pickupCity,
          state: form.pickupState,
          lat: Number(form.pickupLat),
          lng: Number(form.pickupLng),
          windowStart: isoIn(24 * HOUR),
          windowEnd: isoIn(36 * HOUR),
        },
        delivery: {
          city: form.deliveryCity,
          state: form.deliveryState,
          lat: Number(form.deliveryLat),
          lng: Number(form.deliveryLng),
          windowStart: isoIn(72 * HOUR),
          windowEnd: isoIn(80 * HOUR),
        },
        targetRateUsd: Number(form.targetRateUsd),
        maxRateUsd: Number(form.maxRateUsd),
      };
      const res = await callApi<{ loadId: string }>('/v1/loads', { body, idempotencyKey: `web-load-${form.reference}` });
      router.push(`/broker/loads/${res.loadId}`);
      router.refresh();
    } catch (err) {
      setError((err as ClientError).message ?? 'Failed to create load');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card" style={{ maxWidth: 720 }}>
      {error ? (
        <div className="banner error" role="alert">
          {error}
        </div>
      ) : null}
      <div className="form-row">
        <div className="field">
          <label htmlFor="reference">Reference</label>
          <input id="reference" value={form.reference} onChange={(e) => set('reference', e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="equipment">Equipment</label>
          <select id="equipment" value={form.equipment} onChange={(e) => set('equipment', e.target.value)}>
            <option value="dry_van">Dry van</option>
            <option value="reefer">Reefer</option>
            <option value="flatbed">Flatbed</option>
          </select>
        </div>
      </div>
      <div className="form-row">
        <div className="field">
          <label htmlFor="commodity">Commodity</label>
          <input id="commodity" value={form.commodity} onChange={(e) => set('commodity', e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="weight">Weight (lbs)</label>
          <input id="weight" type="number" value={form.weightLbs} onChange={(e) => set('weightLbs', Number(e.target.value))} />
        </div>
      </div>

      <h3>Pickup</h3>
      <div className="form-row">
        <div className="field">
          <label htmlFor="pcity">City</label>
          <input id="pcity" value={form.pickupCity} onChange={(e) => set('pickupCity', e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="pstate">State</label>
          <input id="pstate" value={form.pickupState} onChange={(e) => set('pickupState', e.target.value)} maxLength={2} />
        </div>
      </div>

      <h3>Delivery</h3>
      <div className="form-row">
        <div className="field">
          <label htmlFor="dcity">City</label>
          <input id="dcity" value={form.deliveryCity} onChange={(e) => set('deliveryCity', e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="dstate">State</label>
          <input id="dstate" value={form.deliveryState} onChange={(e) => set('deliveryState', e.target.value)} maxLength={2} />
        </div>
      </div>

      <div className="form-row">
        <div className="field">
          <label htmlFor="target">Target rate (USD)</label>
          <input id="target" type="number" value={form.targetRateUsd} onChange={(e) => set('targetRateUsd', Number(e.target.value))} />
        </div>
        <div className="field">
          <label htmlFor="max">Max rate (USD)</label>
          <input id="max" type="number" value={form.maxRateUsd} onChange={(e) => set('maxRateUsd', Number(e.target.value))} />
        </div>
      </div>
      <p className="hint muted">Pickup/delivery windows are set to a valid future range automatically.</p>

      <button type="submit" className="btn primary" disabled={busy}>
        {busy ? 'Creating…' : 'Create load'}
      </button>
    </form>
  );
}
