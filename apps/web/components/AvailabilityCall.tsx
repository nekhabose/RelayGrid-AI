'use client';

import { useCallback, useEffect, useState } from 'react';
import { callApi, type ClientError } from '@/lib/client-api';
import { titleize, timestamp, type Tone } from '@/lib/format';
import { isViable, outcomeTone, summarizeExtraction, type CarrierCallView } from '@/lib/voice';

interface CarrierLite {
  id: string;
  legalName: string;
  mcNumber: string;
}

const chipClass: Record<Tone, string> = {
  success: 'success',
  warn: 'warn',
  danger: 'error',
  info: 'neutral',
  neutral: 'neutral',
};

/**
 * Use case 1 — carrier availability call, from the console. The broker picks a
 * matched carrier and places the first coverage call; the panel then polls for
 * the schema-validated outcome the voice-service settles back through the API.
 * The ranking/booking stays the domain's job — this only surfaces the call the
 * AI made and the facts the carrier stated.
 */
export function AvailabilityCall({ loadId, carriers }: { loadId: string; carriers: CarrierLite[] }) {
  const [carrierId, setCarrierId] = useState(carriers[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [calls, setCalls] = useState<CarrierCallView[]>([]);

  const carrierName = (id: string) => carriers.find((c) => c.id === id)?.legalName ?? id.slice(0, 8);

  const refresh = useCallback(async () => {
    try {
      setCalls(await callApi<CarrierCallView[]>(`/v1/voice/calls/${loadId}`));
    } catch {
      /* transient — the poll will retry */
    }
  }, [loadId]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [refresh]);

  async function placeCall() {
    if (!carrierId) return;
    setBusy(true);
    setError(null);
    try {
      await callApi(`/v1/voice/availability-call`, { body: { loadId, carrierId } });
      await refresh();
    } catch (err) {
      setError((err as ClientError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <div className="card-head">
        <h2>Carrier availability call</h2>
        <span className="chip neutral">Use case 1</span>
      </div>

      <p className="muted" style={{ marginTop: 0 }}>
        The AI calls a matched carrier and asks if they have a truck for this load, capturing interest, equipment,
        pickup, the right dispatcher, and how they want the details.
      </p>

      {error ? (
        <div className="banner error" role="alert">
          {error}
        </div>
      ) : null}

      <div className="spread" style={{ gap: 12, marginBottom: 14 }}>
        <select
          className="input"
          value={carrierId}
          onChange={(e) => setCarrierId(e.target.value)}
          aria-label="Carrier to call"
        >
          {carriers.length === 0 ? <option value="">No carriers available</option> : null}
          {carriers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.legalName} · MC {c.mcNumber}
            </option>
          ))}
        </select>
        <button className="btn primary" onClick={placeCall} disabled={busy || !carrierId}>
          {busy ? 'Placing…' : 'Call for availability'}
        </button>
      </div>

      {calls.length === 0 ? (
        <div className="empty">No availability calls yet. Place one above to start covering this load.</div>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          {calls.map((call) => {
            const tone = outcomeTone(call.outcome);
            return (
              <div key={call.id} className="card subtle">
                <div className="spread">
                  <strong>{carrierName((call as { carrierId?: string }).carrierId ?? '')}</strong>
                  <span className={`chip ${chipClass[tone]}`}>
                    {call.outcome ? titleize(call.outcome) : titleize(call.status)}
                  </span>
                </div>
                {call.extraction ? (
                  <>
                    <table className="mini">
                      <tbody>
                        {summarizeExtraction(call.extraction).map(([k, v]) => (
                          <tr key={k}>
                            <td className="muted">{k}</td>
                            <td>{v}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {isViable(call) ? (
                      <div className="banner success" role="status">
                        ✓ Live coverage candidate — ready to negotiate.
                      </div>
                    ) : null}
                  </>
                ) : (
                  <p className="muted">Call {titleize(call.status)} · started {timestamp(call.startedAt)}</p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
