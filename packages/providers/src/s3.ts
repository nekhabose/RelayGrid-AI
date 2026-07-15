import { createHash, createHmac } from 'node:crypto';
import { httpRequest } from './http';
import type { HealthStatus, ObjectStore, PutObjectInput } from './types';

/**
 * S3-compatible object storage (spec §20/§22.4 / Workstream G2.5). Implements AWS
 * Signature Version 4 directly (node:crypto HMAC-SHA256) — no AWS SDK — so it
 * works against S3, MinIO, or LocalStack and is testable against a local fake.
 * `put` uploads with a signed Authorization header; `signedGetUrl` produces a
 * query-signed presigned GET so the API never proxies document bytes (they go
 * straight from the browser to storage). Replaces the pre-G2 fabricated
 * `s3://…?sig=signed` string that stored no bytes.
 */
export interface S3Options {
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Custom endpoint for MinIO/LocalStack; defaults to AWS. Path-style is used. */
  endpoint?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Injectable clock (ms) for deterministic presign tests. */
  now?: () => number;
}

const sha256Hex = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer, data: string) => createHmac('sha256', key).update(data).digest();
const UNSIGNED = 'UNSIGNED-PAYLOAD';

function amzDate(now: number): { amzDate: string; dateStamp: string } {
  const iso = new Date(now).toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate: `${iso.slice(0, 15)}Z`, dateStamp: iso.slice(0, 8) };
}

function encodeKey(key: string): string {
  // RFC3986 per-segment encoding; keep '/'.
  return key
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/');
}

export class S3ObjectStore implements ObjectStore {
  readonly name = 's3-object-store';
  private readonly opts: Required<S3Options>;
  private readonly host: string;

  constructor(options: S3Options) {
    this.opts = {
      region: options.region,
      bucket: options.bucket,
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
      endpoint: options.endpoint ?? `https://s3.${options.region}.amazonaws.com`,
      timeoutMs: options.timeoutMs ?? 20_000,
      fetchImpl: options.fetchImpl ?? fetch,
      now: options.now ?? (() => Date.now()),
    };
    this.host = new URL(this.opts.endpoint).host;
  }

  private signingKey(dateStamp: string): Buffer {
    const kDate = hmac(Buffer.from(`AWS4${this.opts.secretAccessKey}`), dateStamp);
    const kRegion = hmac(kDate, this.opts.region);
    const kService = hmac(kRegion, 's3');
    return hmac(kService, 'aws4_request');
  }

  private objectUrl(key: string): string {
    return `${this.opts.endpoint}/${this.opts.bucket}/${encodeKey(key)}`;
  }

  async health(): Promise<HealthStatus> {
    return { provider: this.name, healthy: true };
  }

  async put(input: PutObjectInput): Promise<{ uri: string }> {
    const { amzDate: dt, dateStamp } = amzDate(this.opts.now());
    const path = `/${this.opts.bucket}/${encodeKey(input.key)}`;
    const payloadHash = sha256Hex(input.body);
    const headers: Record<string, string> = {
      host: this.host,
      'content-type': input.contentType,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': dt,
    };
    const signedHeaders = Object.keys(headers).sort().join(';');
    const canonicalHeaders = Object.keys(headers)
      .sort()
      .map((h) => `${h}:${headers[h]}\n`)
      .join('');
    const canonicalRequest = [
      'PUT',
      path,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');
    const scope = `${dateStamp}/${this.opts.region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', dt, scope, sha256Hex(canonicalRequest)].join('\n');
    const signature = hmac(this.signingKey(dateStamp), stringToSign).toString('hex');
    const authorization =
      `AWS4-HMAC-SHA256 Credential=${this.opts.accessKeyId}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`;

    await httpRequest(this.objectUrl(input.key), {
      method: 'PUT',
      provider: 's3',
      headers: { ...headers, authorization },
      body: input.body,
      timeoutMs: this.opts.timeoutMs,
      fetchImpl: this.opts.fetchImpl,
    });
    return { uri: `s3://${this.opts.bucket}/${input.key}` };
  }

  /** Presigned GET (query-param SigV4) — a time-limited direct-download URL. */
  async signedGetUrl(key: string, ttlSeconds: number): Promise<string> {
    const { amzDate: dt, dateStamp } = amzDate(this.opts.now());
    const path = `/${this.opts.bucket}/${encodeKey(key)}`;
    const scope = `${dateStamp}/${this.opts.region}/s3/aws4_request`;
    const query = new URLSearchParams({
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${this.opts.accessKeyId}/${scope}`,
      'X-Amz-Date': dt,
      'X-Amz-Expires': String(ttlSeconds),
      'X-Amz-SignedHeaders': 'host',
    });
    const canonicalRequest = [
      'GET',
      path,
      query.toString(),
      `host:${this.host}\n`,
      'host',
      UNSIGNED,
    ].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256', dt, scope, sha256Hex(canonicalRequest)].join('\n');
    const signature = hmac(this.signingKey(dateStamp), stringToSign).toString('hex');
    return `${this.objectUrl(key)}?${query.toString()}&X-Amz-Signature=${signature}`;
  }
}
