import { describe, it, expect } from 'vitest';
import { ForbiddenError } from '@relaygrid/contracts';
import { parseX12 } from '@relaygrid/domain';
import { makeHarness, ctx } from './test-harness';

const EL = '*';
const SG = '~';
const SUB = ':';

function pad(s: string, n: number): string {
  return s.slice(0, n).padEnd(n, ' ');
}
function isa(cn9: string): string {
  return [
    'ISA', '00', pad('', 10), '00', pad('', 10),
    'ZZ', pad('SHIPPER', 15), 'ZZ', pad('RELAYGRID', 15),
    '260715', '0000', 'U', '00401', cn9, '0', 'P', SUB,
  ].join(EL);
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

const tender204 = (cn: string) =>
  interchange('204', cn, [
    ['B2', '', 'SCAC1', '', 'SHIPX'],
    ['L11', 'REF-EDI-1', 'CN'],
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

const admin = () => ctx({ roles: ['administrator'] });
const dispatcher = () => ctx({ roles: ['dispatcher'] });

describe('EdiService — 204 tender ingestion (§25)', () => {
  it('creates a load from a 204 and is idempotent on redelivery', async () => {
    const { app } = makeHarness();
    const res = await app.ediService.ingestTender(admin(), tender204('1'));
    expect(res.loads).toHaveLength(1);
    const { loadId, reference, replayed } = res.loads[0];
    expect(reference).toBe('REF-EDI-1');
    expect(replayed).toBe(false);

    const load = await app.loadService.get(admin(), loadId);
    expect(load?.source).toBe('edi');
    expect(load?.equipment).toBe('dry_van');
    expect(load?.weightLbs).toBe(40000);
    expect(load?.targetRate.cents).toBe(180000);
    expect(load?.pickup.state).toBe('IL');
    expect(load?.delivery.state).toBe('TX');

    // Redelivery of the same interchange replays (no duplicate load).
    const again = await app.ediService.ingestTender(admin(), tender204('1'));
    expect(again.loads[0].replayed).toBe(true);
    expect(again.loads[0].loadId).toBe(loadId);
  });

  it('denies ingestion without edi:process', async () => {
    const { app } = makeHarness();
    await expect(app.ediService.ingestTender(dispatcher(), tender204('2'))).rejects.toThrow(ForbiddenError);
  });
});

describe('EdiService — 214 status ingestion (§25)', () => {
  it('records a tracking event against the linked shipment', async () => {
    const { app } = makeHarness();
    const res = await app.ediService.ingestTender(admin(), tender204('1'));
    const loadId = res.loads[0].loadId;
    // Start a shipment for the tendered load (status: booked).
    await app.trackingService.startShipment(admin(), { loadId, bookingId: 'bk-edi', carrierId: 'c-edi' });

    const status214 = interchange('214', '5', [
      ['B10', 'REF-EDI-1', '', 'SCAC1'],
      ['AT7', 'CD', '', '', '', '20260716', '0900'], // CD → dispatched (legal from booked)
      ['MS1', 'Chicago', 'IL'],
    ]);
    const out = await app.ediService.ingestStatus(admin(), status214);
    expect(out.statuses[0].mappedStatus).toBe('dispatched');
    expect(out.statuses[0].recorded).toBe(true);
    const shipment = await app.trackingService.shipmentForLoad(admin(), loadId);
    expect(shipment?.status).toBe('dispatched');
  });
});

describe('EdiService — 990 response (§25)', () => {
  it('builds a parseable accept response', async () => {
    const { app } = makeHarness();
    const { edi } = await app.ediService.buildResponse(admin(), {
      senderId: 'RELAYGRID', receiverId: 'SHIPPER', scac: 'SCAC1',
      shipmentId: 'SHIPX', accept: true, controlNumber: '42',
    });
    const parsed = parseX12(edi);
    expect(parsed.transactionSets[0].id).toBe('990');
  });
});
