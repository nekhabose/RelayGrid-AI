'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { callApi, type ClientError } from '@/lib/client-api';
import { money, titleize, usdCents } from '@/lib/format';
import type { MatchResultView } from '@/lib/types';

/** Ordered path a load walks before it can be booked (mirrors loadStateMachine). */
const PATH = ['validating', 'open', 'matching', 'sourcing', 'negotiating'] as const;

interface CarrierLite {
  id: string;
  legalName: string;
  mcNumber: string;
}

/**
 * The exit-gate flow (spec §4.5 / gap G3): advance a load, run deterministic
 * matching, and book an eligible truck — all against the live API, no curl. The
 * model-authored explanation (§4.7) is shown when the AI gateway is wired; the
 * ranking + booking are the domain's, not the model's.
 */
export function CoverLoad({
  loadId,
  status,
  carriers,
  brokerName,
}: {
  loadId: string;
  status: string;
  carriers: CarrierLite[];
  brokerName: string;
}) {
  const router = useRouter();
  const [current, setCurrent] = useState(status);
  const [matches, setMatches] = useState<MatchResultView[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [booking, setBooking] = useState<{ bookingId: string; carrier: string } | null>(null);

  const carrierById = new Map(carriers.map((c) => [c.id, c]));
  const isBooked = ['reserved', 'booked', 'dispatched'].includes(current);
  const atNegotiating = current === 'negotiating' || isBooked;

  async function advance() {
    setBusy('advance');
    setError(null);
    try {
      const startIdx = PATH.indexOf(current as (typeof PATH)[number]);
      const remaining = PATH.slice(startIdx < 0 ? 0 : startIdx + 1);
      let last = current;
      for (const to of remaining) {
        await callApi(`/v1/loads/${loadId}/transition`, { body: { to } });
        last = to;
        setCurrent(to);
      }
      setCurrent(last);
      router.refresh();
    } catch (err) {
      setError((err as ClientError).message);
    } finally {
      setBusy(null);
    }
  }

  async function runMatching() {
    setBusy('match');
    setError(null);
    try {
      const results = await callApi<MatchResultView[]>(`/v1/loads/${loadId}/matches`, { method: 'POST' });
      setMatches(results);
    } catch (err) {
      setError((err as ClientError).message);
    } finally {
      setBusy(null);
    }
  }

  async function book(m: MatchResultView) {
    const carrier = carrierById.get(m.carrierId);
    if (!carrier) {
      setError('Carrier details unavailable for this candidate.');
      return;
    }
    setBusy(`book-${m.availabilityId}`);
    setError(null);
    try {
      const res = await callApi<{ bookingId: string }>(`/v1/bookings`, {
        body: {
          loadId,
          availabilityId: m.availabilityId,
          carrierId: m.carrierId,
          carrierName: carrier.legalName,
          carrierMc: carrier.mcNumber,
          brokerName,
          agreedRateUsd: Math.round(m.recommendedOffer.cents / 100),
        },
        idempotencyKey: `web-book-${loadId}-${m.availabilityId}`,
      });
      setBooking({ bookingId: res.bookingId, carrier: carrier.legalName });
      setCurrent('booked');
      router.refresh();
    } catch (err) {
      setError((err as ClientError).message);
    } finally {
      setBusy(null);
    }
  }

  const eligible = matches?.filter((m) => m.eligible) ?? [];

  return (
    <section className="card">
      <div className="card-head">
        <h2>Cover this load</h2>
        <span className={`chip ${isBooked ? 'success' : atNegotiating ? 'warn' : 'neutral'}`}>{titleize(current)}</span>
      </div>

      {error ? (
        <div className="banner error" role="alert">
          {error}
        </div>
      ) : null}
      {booking ? (
        <div className="banner success" role="status">
          ✓ Booked with <strong>{booking.carrier}</strong> — booking{' '}
          <span className="mono">{booking.bookingId.slice(0, 12)}</span>. Double-booking the same truck is now impossible.
        </div>
      ) : null}

      <ol style={{ paddingLeft: 18, margin: '0 0 14px' }}>
        <li style={{ marginBottom: 10 }}>
          <div className="spread">
            <span>Advance the load to a negotiable state.</span>
            <button className="btn sm" onClick={advance} disabled={atNegotiating || busy === 'advance'}>
              {busy === 'advance' ? 'Advancing…' : atNegotiating ? 'Ready' : 'Advance to negotiating'}
            </button>
          </div>
        </li>
        <li style={{ marginBottom: 10 }}>
          <div className="spread">
            <span>Run deterministic matching against posted capacity.</span>
            <button className="btn sm" onClick={runMatching} disabled={busy === 'match'}>
              {busy === 'match' ? 'Matching…' : 'Run matching'}
            </button>
          </div>
        </li>
        <li>Book an eligible truck below.</li>
      </ol>

      {matches === null ? null : eligible.length === 0 ? (
        <div className="empty">
          No eligible carriers. Post capacity on the <a href="/broker/capacity">Carriers &amp; capacity</a> page, then
          re-run matching.
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Rank</th>
                <th>Carrier</th>
                <th>Deadhead</th>
                <th>Rec. offer</th>
                <th>Confidence</th>
                <th>Why</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {eligible.map((m) => {
                const c = carrierById.get(m.carrierId);
                return (
                  <tr key={m.availabilityId}>
                    <td>#{m.rank}</td>
                    <td>{c ? c.legalName : m.carrierId.slice(0, 8)}</td>
                    <td>{Math.round(m.estimatedDeadheadMiles)} mi</td>
                    <td>{money(m.recommendedOffer)}</td>
                    <td>{Math.round(m.confidence * 100)}%</td>
                    <td className="wrap muted" style={{ maxWidth: 260 }}>
                      {m.explanationInputs?.explanation ?? '—'}
                    </td>
                    <td>
                      <button
                        className="btn sm primary"
                        onClick={() => book(m)}
                        disabled={isBooked || busy === `book-${m.availabilityId}`}
                      >
                        {busy === `book-${m.availabilityId}` ? 'Booking…' : `Book · ${usdCents(m.recommendedOffer.cents)}`}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
