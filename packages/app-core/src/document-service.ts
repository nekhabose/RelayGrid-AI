import {
  InvalidTransitionError,
  NotFoundError,
  type MutableRepository,
  type Repository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  applyClassification,
  createDocument,
  isProofOfDelivery,
  markDuplicate,
  markScanned,
  validateDocumentAgainstLoad,
  type ClassificationResult,
  type DocumentRecord,
  type Load,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { CircuitBreaker, type MalwareScanner, type ObjectStore } from '@relaygrid/providers';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';
import type { TrackingService } from './tracking-service';

export interface DocumentServiceDeps extends ServiceDeps {
  documents: MutableRepository<DocumentRecord>;
  loads: Repository<Load>;
  trackingService: TrackingService;
  /** Real object storage (Workstream G2.5). Absent ⇒ metadata-only + fabricated URL. */
  objectStore?: ObjectStore;
  /** Real malware scanning (Workstream G2.5). Absent ⇒ trust the client verdict. */
  malwareScanner?: MalwareScanner;
}

export interface IngestDocumentInput {
  type: string;
  channel: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  checksum: string;
  loadId?: string | null;
  shipmentId?: string | null;
  carrierId?: string | null;
  /** Simulated malware-scan verdict, used only when no real scanner + bytes are present. */
  scanClean?: boolean;
  /** The document bytes. When present with a wired scanner/store, the file is
   *  really scanned and stored (Workstream G2.5) rather than metadata-only. */
  bytes?: Buffer;
}

export interface IngestDocumentResult {
  documentId: string;
  status: DocumentRecord['status'];
  duplicate: boolean;
}

/**
 * Document management (spec §22 / plan Phase 2). Runs the ingestion pipeline —
 * store + checksum + malware scan + duplicate detection — and applies
 * schema-validated classification/extraction, flagging low-confidence results for
 * human correction rather than trusting them. Proof-of-delivery capture advances
 * the shipment lifecycle. Storage keys are tenant-prefixed for isolation (§22.4).
 */
export class DocumentService {
  private readonly breaker = new CircuitBreaker();
  constructor(private readonly deps: DocumentServiceDeps) {}

  /** Real malware verdict when a scanner and bytes are both present; otherwise the
   *  caller-supplied verdict. A scan error is fail-closed → quarantine (§22.3). */
  private async scanVerdict(input: IngestDocumentInput): Promise<boolean> {
    if (this.deps.malwareScanner && input.bytes) {
      try {
        const result = await this.breaker.execute(() =>
          (this.deps.malwareScanner as MalwareScanner).scan(input.bytes as Buffer),
        );
        return result.clean;
      } catch (err) {
        this.deps.logger.error('malware scan failed; quarantining', {
          error: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    }
    return input.scanClean ?? true;
  }

  async ingest(ctx: RequestContext, input: IngestDocumentInput): Promise<IngestDocumentResult> {
    return withSpan('DocumentService.ingest', async () => {
      authorize(ctx, 'documents:manage', ctx.tenantId);
      const nowIso = this.deps.clock.now().toISOString();

      let doc = createDocument({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        type: input.type,
        channel: input.channel,
        filename: input.filename,
        contentType: input.contentType,
        sizeBytes: input.sizeBytes,
        checksum: input.checksum,
        loadId: input.loadId,
        shipmentId: input.shipmentId,
        carrierId: input.carrierId,
        now: nowIso,
      });
      await this.deps.documents.insert(ctx, doc);

      // Store the bytes at the tenant-prefixed key before scanning (Workstream G2.5).
      if (this.deps.objectStore && input.bytes) {
        try {
          await this.breaker.execute(() =>
            (this.deps.objectStore as ObjectStore).put({
              key: doc.storageKey,
              body: input.bytes as Buffer,
              contentType: input.contentType,
            }),
          );
        } catch (err) {
          this.deps.logger.error('object store put failed', {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // Malware scan (§22.3) — quarantine on failure, never process further.
      const scanClean = await this.scanVerdict(input);
      doc = markScanned(doc, scanClean, nowIso);
      await this.deps.documents.update(ctx, doc, doc.version - 1);

      // Duplicate detection by checksum (§22.3), scoped to the tenant.
      let duplicate = false;
      if (doc.status !== 'quarantined') {
        const existing = (await this.deps.documents.list(ctx)).find(
          (d) => d.id !== doc.id && d.checksum === doc.checksum && d.status !== 'duplicate',
        );
        if (existing) {
          doc = markDuplicate(doc, existing.id, nowIso);
          await this.deps.documents.update(ctx, doc, doc.version - 1);
          duplicate = true;
        }
      }

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'document.received',
          aggregateId: doc.id,
          aggregateType: 'document',
          payload: { type: doc.type, channel: doc.channel, status: doc.status, duplicate },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'document.ingest',
        resourceType: 'document',
        resourceId: doc.id,
        outcome: doc.status === 'quarantined' ? 'failure' : 'success',
        reason: doc.status === 'quarantined' ? 'malware scan failed' : null,
        metadata: { type: doc.type, channel: doc.channel, duplicate },
      });
      return { documentId: doc.id, status: doc.status, duplicate };
    });
  }

  /**
   * Apply a classification/extraction result (§22.3). Validates against the linked
   * load when present; a low-confidence result flags the document for human
   * correction. Returns the updated record and any validation mismatches.
   */
  async classify(
    ctx: RequestContext,
    id: string,
    result: ClassificationResult,
    confidenceThreshold = 0.7,
  ): Promise<{ document: DocumentRecord; validationIssues: string[] }> {
    authorize(ctx, 'documents:manage', ctx.tenantId);
    const current = await this.requireDocument(ctx, id);
    const nowIso = this.deps.clock.now().toISOString();
    let doc = applyClassification(current, result, nowIso, confidenceThreshold);

    let validationIssues: string[] = [];
    if (doc.loadId) {
      const load = await this.deps.loads.findById(ctx, doc.loadId);
      if (load) {
        validationIssues = validateDocumentAgainstLoad(doc, load);
        if (validationIssues.length === 0 && !doc.extractionFlagged) {
          doc = { ...doc, status: 'validated', version: doc.version + 1 };
        } else if (validationIssues.length > 0) {
          doc = { ...doc, status: 'flagged', extractionFlagged: true, version: doc.version + 1 };
        }
      }
    }
    await this.deps.documents.update(ctx, doc, current.version);

    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'document.classified',
        aggregateId: doc.id,
        aggregateType: 'document',
        payload: { classification: doc.classification, confidence: doc.classificationConfidence, status: doc.status },
      }),
    );
    await audit(this.deps, ctx, {
      action: 'document.classify',
      resourceType: 'document',
      resourceId: doc.id,
      outcome: 'success',
      metadata: { classification: doc.classification, status: doc.status, validationIssues },
    });

    // A validated PoD advances the shipment lifecycle (§20.2, §22).
    if (isProofOfDelivery(doc) && doc.shipmentId && validationIssues.length === 0) {
      await this.advanceShipmentForPod(ctx, doc);
    }
    return { document: doc, validationIssues };
  }

  /** Convenience: ingest + classify a proof of delivery in one call (mobile PoD). */
  async recordProofOfDelivery(
    ctx: RequestContext,
    input: Omit<IngestDocumentInput, 'type'> & { confidence?: number; reference?: string },
  ): Promise<{ documentId: string; status: DocumentRecord['status']; validationIssues: string[] }> {
    const ingested = await this.ingest(ctx, { ...input, type: 'proof_of_delivery' });
    if (ingested.duplicate || ingested.status === 'quarantined') {
      return { documentId: ingested.documentId, status: ingested.status, validationIssues: [] };
    }
    const { document, validationIssues } = await this.classify(ctx, ingested.documentId, {
      type: 'proof_of_delivery',
      confidence: input.confidence ?? 0.95,
      extraction: input.reference ? { reference: input.reference } : {},
    });
    return { documentId: document.id, status: document.status, validationIssues };
  }

  async get(ctx: RequestContext, id: string): Promise<DocumentRecord | null> {
    authorize(ctx, 'documents:manage', ctx.tenantId);
    return this.deps.documents.findById(ctx, id);
  }

  async list(ctx: RequestContext, filter: { loadId?: string; shipmentId?: string } = {}): Promise<DocumentRecord[]> {
    authorize(ctx, 'documents:manage', ctx.tenantId);
    let rows = await this.deps.documents.list(ctx);
    if (filter.loadId) rows = rows.filter((d) => d.loadId === filter.loadId);
    if (filter.shipmentId) rows = rows.filter((d) => d.shipmentId === filter.shipmentId);
    return rows;
  }

  /** A time-limited signed URL for a stored document (§22.4). Uses the real object
   *  store's presigned URL when wired (Workstream G2.5), else a placeholder. */
  async signedUrl(ctx: RequestContext, id: string, ttlSeconds = 300): Promise<string> {
    const doc = await this.requireDocument(ctx, id);
    if (this.deps.objectStore) {
      return this.deps.objectStore.signedGetUrl(doc.storageKey, ttlSeconds);
    }
    const expires = this.deps.clock.now().getTime() + ttlSeconds * 1000;
    return `s3://relaygrid/${doc.storageKey}?expires=${expires}&sig=signed`;
  }

  private async advanceShipmentForPod(ctx: RequestContext, doc: DocumentRecord): Promise<void> {
    if (!doc.shipmentId) return;
    try {
      await this.deps.trackingService.recordEvent(ctx, {
        shipmentId: doc.shipmentId,
        type: 'document_received',
        source: 'mobile_link',
        assertedStatus: 'pod_received',
        evidence: doc.storageKey,
        notes: 'proof of delivery received',
      });
    } catch (err) {
      // If the shipment is not yet delivered, PoD is attached without advancing;
      // a normal delivered event will let a re-uploaded PoD advance it later.
      if (!(err instanceof InvalidTransitionError)) throw err;
      this.deps.logger.info('PoD received before shipment delivered; not advancing', {
        shipmentId: doc.shipmentId,
      });
    }
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'pod.received',
        aggregateId: doc.shipmentId,
        aggregateType: 'shipment',
        payload: { documentId: doc.id },
      }),
    );
  }

  private async requireDocument(ctx: RequestContext, id: string): Promise<DocumentRecord> {
    const doc = await this.deps.documents.findById(ctx, id);
    if (!doc) throw new NotFoundError(`document ${id} not found`);
    return doc;
  }
}
