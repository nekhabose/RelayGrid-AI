'use client';

import { useState } from 'react';
import { callApi, type ClientError } from '@/lib/client-api';

/** Build + ingest an ANSI X12 interchange (§25). The builder mirrors
 *  scripts/edi-fixture.mjs so the admin can generate a well-formed 204 tender /
 *  214 status and post it through the same guarded ingest the API exposes. */
const EL = '*';
const SG = '~';
const SUB = ':';
const pad = (s: string, n: number) => s.slice(0, n).padEnd(n, ' ');

function isa(cn9: string): string {
  return ['ISA', '00', pad('', 10), '00', pad('', 10), 'ZZ', pad('SHIPPER', 15), 'ZZ', pad('RELAYGRID', 15), '260715', '0000', 'U', '00401', cn9, '0', 'P', SUB].join(EL);
}
function interchange(stId: string, cn: string, dataSegments: string[][]): string {
  const cn9 = cn.padStart(9, '0');
  const gs = ['GS', 'SM', 'SHIPPER', 'RELAYGRID', '20260715', '0000', cn, 'X', '004010'].join(EL);
  const st = ['ST', stId, cn.padStart(4, '0')].join(EL);
  const body = dataSegments.map((s) => s.join(EL));
  const se = ['SE', String(body.length + 2), cn.padStart(4, '0')].join(EL);
  const ge = ['GE', '1', cn].join(EL);
  const iea = ['IEA', '1', cn9].join(EL);
  return [isa(cn9), gs, st, ...body, se, ge, iea].map((s) => s + SG).join('');
}
function tender(cn: string, reference: string): string {
  return interchange('204', cn, [
    ['B2', '', 'SCAC1', '', 'SHIPX'],
    ['L11', reference, 'CN'],
    ['N7', '', 'T', '', '', '', '', '', '', '', '', 'TV'],
    ['AT8', 'G', 'L', '40000'],
    ['L1', '', '', '', '1800.00'],
    ['S5', '1', 'LD'],
    ['N4', 'Chicago', 'IL'],
    ['G62', '10', '20260716', '1', '0800'],
    ['S5', '2', 'UL'],
    ['N4', 'Dallas', 'TX'],
    ['G62', '10', '20260718', '1', '1600'],
  ]);
}
function statusMsg(cn: string, reference: string): string {
  return interchange('214', cn, [
    ['B10', reference, '', 'SCAC1'],
    ['AT7', 'CD', '', '', '', '20260716', '0900'],
    ['MS1', 'Chicago', 'IL'],
  ]);
}

export function EdiIngest() {
  const cn = String(700 + (Date.now() % 200));
  const ref = `WEB-EDI-${cn}`;
  const [edi, setEdi] = useState(() => tender(cn, ref));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  async function ingest(path: '/v1/edi/tenders' | '/v1/edi/statuses') {
    setBusy(true);
    setMsg(null);
    try {
      const res = await callApi<Record<string, unknown>>(path, { body: { edi } });
      setMsg({ tone: 'success', text: `Ingested → ${JSON.stringify(res).slice(0, 160)}` });
    } catch (err) {
      setMsg({ tone: 'error', text: (err as ClientError).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <h2>Ingest an X12 interchange</h2>
      {msg ? (
        <div className={`banner ${msg.tone}`} role="status">
          {msg.text}
        </div>
      ) : null}
      <div className="inline-actions" style={{ marginBottom: 10 }}>
        <button className="btn sm" onClick={() => setEdi(tender(cn, ref))} disabled={busy}>
          Sample 204 tender
        </button>
        <button className="btn sm" onClick={() => setEdi(statusMsg(cn, ref))} disabled={busy}>
          Sample 214 status
        </button>
      </div>
      <div className="field">
        <label htmlFor="edi">Raw interchange</label>
        <textarea id="edi" rows={5} value={edi} onChange={(e) => setEdi(e.target.value)} className="mono" />
      </div>
      <div className="inline-actions">
        <button className="btn primary" onClick={() => ingest('/v1/edi/tenders')} disabled={busy}>
          Ingest as 204 tender
        </button>
        <button className="btn" onClick={() => ingest('/v1/edi/statuses')} disabled={busy}>
          Ingest as 214 status
        </button>
      </div>
    </div>
  );
}
