import type { TenantOwned } from '@relaygrid/contracts';
import { ValidationError } from '@relaygrid/contracts';
import type { Load } from './load';

/**
 * Document management (spec §22 / plan Phase 2). Every artifact — rate
 * confirmation, BOL, proof of delivery, insurance — flows through the same
 * pipeline: malware scan → store original → checksum → classify → extract →
 * validate against the expected load → dedupe → flag low-confidence (§22.3).
 * Extraction is schema-validated and NEVER trusted for transactional facts; a
 * low-confidence extraction is flagged for human correction, not acted upon.
 */

/** Supported document types (spec §22.1). */
export const DOCUMENT_TYPES = [
  'rate_confirmation',
  'w9',
  'certificate_of_insurance',
  'operating_authority',
  'driver_license',
  'truck_photo',
  'trailer_photo',
  'bill_of_lading',
  'proof_of_delivery',
  'lumper_receipt',
  'detention_document',
  'invoice',
  'claim_document',
  'unknown',
] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/** Ingestion channels (spec §22.2). */
export const INGESTION_CHANNELS = [
  'web_upload',
  'mobile_upload',
  'email_attachment',
  'sms_link',
  'api',
  'tms_integration',
  'scanned',
] as const;

export type IngestionChannel = (typeof INGESTION_CHANNELS)[number];

export const DOCUMENT_STATUSES = [
  'received',
  'malware_scanned',
  'classified',
  'validated',
  'flagged',
  'quarantined',
  'duplicate',
] as const;

export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export interface DocumentRecord extends TenantOwned {
  id: string;
  tenantId: string;
  loadId: string | null;
  shipmentId: string | null;
  carrierId: string | null;
  type: DocumentType;
  channel: IngestionChannel;
  filename: string;
  contentType: string;
  sizeBytes: number;
  /** Content checksum (§22.3) — the basis of duplicate detection. */
  checksum: string;
  /** Tenant-prefixed object key (§22.4 tenant isolation). */
  storageKey: string;
  status: DocumentStatus;
  malwareScanned: boolean;
  classification: DocumentType | null;
  classificationConfidence: number | null;
  extraction: Record<string, unknown>;
  /** True when extraction confidence fell below threshold (§22.3). */
  extractionFlagged: boolean;
  duplicateOf: string | null;
  retentionUntil: string | null;
  legalHold: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface NewDocumentInput {
  id: string;
  tenantId: string;
  type: string;
  channel: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  checksum: string;
  loadId?: string | null;
  shipmentId?: string | null;
  carrierId?: string | null;
  retentionUntil?: string | null;
  now: string;
}

export function isDocumentType(value: string): value is DocumentType {
  return (DOCUMENT_TYPES as readonly string[]).includes(value);
}

export function isIngestionChannel(value: string): value is IngestionChannel {
  return (INGESTION_CHANNELS as readonly string[]).includes(value);
}

/** Tenant-prefixed, versionable object key (§22.4). Never guessable across tenants. */
export function buildStorageKey(tenantId: string, documentId: string, filename: string): string {
  const safe = filename.replace(/[^A-Za-z0-9._-]/g, '_');
  return `${tenantId}/documents/${documentId}/${safe}`;
}

export function createDocument(input: NewDocumentInput): DocumentRecord {
  const issues: string[] = [];
  if (!isDocumentType(input.type)) issues.push(`unknown document type: ${input.type}`);
  if (!isIngestionChannel(input.channel)) issues.push(`unknown ingestion channel: ${input.channel}`);
  if (!input.filename.trim()) issues.push('filename is required');
  if (!input.checksum.trim()) issues.push('checksum is required');
  if (!(input.sizeBytes > 0)) issues.push('sizeBytes must be positive');
  if (issues.length > 0) throw new ValidationError('Document failed validation', issues);
  return {
    id: input.id,
    tenantId: input.tenantId,
    loadId: input.loadId ?? null,
    shipmentId: input.shipmentId ?? null,
    carrierId: input.carrierId ?? null,
    type: input.type as DocumentType,
    channel: input.channel as IngestionChannel,
    filename: input.filename.trim(),
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    checksum: input.checksum.trim(),
    storageKey: buildStorageKey(input.tenantId, input.id, input.filename),
    status: 'received',
    malwareScanned: false,
    classification: null,
    classificationConfidence: null,
    extraction: {},
    extractionFlagged: false,
    duplicateOf: null,
    retentionUntil: input.retentionUntil ?? null,
    legalHold: false,
    createdAt: input.now,
    updatedAt: input.now,
    version: 1,
  };
}

/** Record the malware-scan result (§22.3). A failed scan quarantines the file. */
export function markScanned(doc: DocumentRecord, clean: boolean, now: string): DocumentRecord {
  return {
    ...doc,
    malwareScanned: true,
    status: clean ? 'malware_scanned' : 'quarantined',
    updatedAt: now,
    version: doc.version + 1,
  };
}

/** Flag a document as a duplicate of a previously ingested one (§22.3). */
export function markDuplicate(doc: DocumentRecord, ofDocumentId: string, now: string): DocumentRecord {
  return {
    ...doc,
    status: 'duplicate',
    duplicateOf: ofDocumentId,
    updatedAt: now,
    version: doc.version + 1,
  };
}

export interface ClassificationResult {
  type: DocumentType;
  confidence: number;
  extraction?: Record<string, unknown>;
}

/**
 * Apply a (schema-validated) classification/extraction result (§22.3). Below the
 * confidence threshold the document is FLAGGED for human correction rather than
 * trusted — the same no-blind-trust stance the voice and email agents take.
 */
export function applyClassification(
  doc: DocumentRecord,
  result: ClassificationResult,
  now: string,
  confidenceThreshold = 0.7,
): DocumentRecord {
  if (result.confidence < 0 || result.confidence > 1) {
    throw new ValidationError('classification confidence must be within [0, 1]');
  }
  const flagged = result.confidence < confidenceThreshold;
  return {
    ...doc,
    classification: result.type,
    classificationConfidence: result.confidence,
    extraction: result.extraction ?? {},
    extractionFlagged: flagged,
    status: flagged ? 'flagged' : 'classified',
    updatedAt: now,
    version: doc.version + 1,
  };
}

/**
 * Validate a classified document against the load it claims to belong to (§22.3).
 * Returns human-readable mismatches; an empty array means it validates. Pure — the
 * service decides whether mismatches flag the document or block a status advance.
 */
export function validateDocumentAgainstLoad(doc: DocumentRecord, load: Load): string[] {
  const issues: string[] = [];
  if (doc.loadId && doc.loadId !== load.id) {
    issues.push('document is linked to a different load');
  }
  const ref = doc.extraction['reference'];
  if (typeof ref === 'string' && ref.trim() && ref.trim() !== load.reference) {
    issues.push(`extracted reference "${ref}" does not match load reference "${load.reference}"`);
  }
  return issues;
}

/** True when a document is a proof of delivery ready to advance a shipment. */
export function isProofOfDelivery(doc: DocumentRecord): boolean {
  const type = doc.classification ?? doc.type;
  return type === 'proof_of_delivery';
}
