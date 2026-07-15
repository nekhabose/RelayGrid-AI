import { describe, it, expect } from 'vitest';
import type { RequestContext } from '@relaygrid/contracts';
import { ctx, loadInput, makeHarness } from './test-harness';
import type { Application } from './application';

function docInput(overrides: Record<string, unknown> = {}) {
  return {
    type: 'bill_of_lading',
    channel: 'email_attachment',
    filename: 'bol.pdf',
    contentType: 'application/pdf',
    sizeBytes: 8000,
    checksum: 'sum-1',
    ...overrides,
  };
}

/** Start a shipment and drive it to `delivered` so a PoD can advance it. */
async function deliveredShipment(app: Application, c: RequestContext): Promise<string> {
  const { shipmentId } = await app.trackingService.startShipment(c, { loadId: 'l1', bookingId: 'bk1', carrierId: 'cr1' });
  const path = ['dispatched', 'en_route_pickup', 'arrived_pickup', 'loading', 'picked_up', 'in_transit', 'arrived_delivery', 'unloading', 'delivered'] as const;
  for (const to of path) {
    await app.trackingService.recordEvent(c, { shipmentId, type: 'status_update', source: 'driver_gps', assertedStatus: to });
  }
  return shipmentId;
}

describe('DocumentService (§22)', () => {
  it('ingests a document with malware scan and a tenant-prefixed key', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const res = await app.documentService.ingest(c, docInput());
    expect(res.status).toBe('malware_scanned');
    const doc = await app.documentService.get(c, res.documentId);
    expect(doc?.storageKey).toBe('tenant-a/documents/' + res.documentId + '/bol.pdf');
    expect(bus.ofType('document.received')).toHaveLength(1);
  });

  it('quarantines a document that fails the malware scan', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const res = await app.documentService.ingest(c, docInput({ scanClean: false }));
    expect(res.status).toBe('quarantined');
  });

  it('detects a duplicate by checksum (§22.3)', async () => {
    const { app } = makeHarness();
    const c = ctx();
    await app.documentService.ingest(c, docInput({ checksum: 'dup' }));
    const second = await app.documentService.ingest(c, docInput({ checksum: 'dup', filename: 'copy.pdf' }));
    expect(second.duplicate).toBe(true);
    expect(second.status).toBe('duplicate');
  });

  it('classifies and validates a document against its load; flags low confidence', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const load = await app.loadService.create(c, loadInput());
    const ingested = await app.documentService.ingest(c, docInput({ loadId: load.loadId }));

    const good = await app.documentService.classify(c, ingested.documentId, {
      type: 'bill_of_lading',
      confidence: 0.95,
      extraction: { reference: 'REF-1' },
    });
    expect(good.document.status).toBe('validated');
    expect(good.validationIssues).toEqual([]);

    const ingested2 = await app.documentService.ingest(c, docInput({ loadId: load.loadId, checksum: 'sum-2' }));
    const bad = await app.documentService.classify(c, ingested2.documentId, {
      type: 'bill_of_lading',
      confidence: 0.95,
      extraction: { reference: 'WRONG' },
    });
    expect(bad.document.status).toBe('flagged');
    expect(bad.validationIssues).toHaveLength(1);
  });

  it('a proof of delivery advances the shipment to pod_received', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const shipmentId = await deliveredShipment(app, c);
    const res = await app.documentService.recordProofOfDelivery(c, {
      channel: 'mobile_upload',
      filename: 'pod.jpg',
      contentType: 'image/jpeg',
      sizeBytes: 20000,
      checksum: 'pod-1',
      shipmentId,
    });
    expect(res.status).toBe('classified');
    const shipment = await app.trackingService.getShipment(c, shipmentId);
    expect(shipment?.status).toBe('pod_received');
    expect(bus.ofType('pod.received')).toHaveLength(1);
  });
});
