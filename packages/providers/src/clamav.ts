import { connect } from 'node:net';
import type { HealthStatus, MalwareScanner, ScanResult } from './types';

/**
 * ClamAV malware scanner over the clamd TCP INSTREAM protocol (spec §22.3 /
 * Workstream G2.5). Replaces the client-supplied `scanClean` boolean the document
 * pipeline used to trust. The wire protocol is exact and dependency-free: send
 * `zINSTREAM\0`, then length-prefixed chunks, then a zero-length terminator;
 * clamd replies `stream: OK` (clean) or `stream: <sig> FOUND` (infected). This is
 * the real clamd contract, so it runs against a real clamd or a local fake.
 */
export interface ClamAvOptions {
  host: string;
  port: number;
  timeoutMs?: number;
  /** Max bytes to stream per chunk (clamd default StreamMaxLength safe chunk). */
  chunkSize?: number;
}

export class ClamAvScanner implements MalwareScanner {
  readonly name = 'clamav-scanner';
  private readonly timeoutMs: number;
  private readonly chunkSize: number;

  constructor(private readonly opts: ClamAvOptions) {
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.chunkSize = opts.chunkSize ?? 64 * 1024;
  }

  async health(): Promise<HealthStatus> {
    try {
      const reply = await this.command('zPING\0');
      return { provider: this.name, healthy: reply.startsWith('PONG'), detail: reply };
    } catch (err) {
      return { provider: this.name, healthy: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  async scan(bytes: Buffer): Promise<ScanResult> {
    const reply = await this.instream(bytes);
    // "stream: OK" | "stream: Eicar-Test-Signature FOUND" | "... ERROR"
    if (/\bOK\b/.test(reply) && !/FOUND/.test(reply)) return { clean: true, signature: null };
    const found = reply.match(/stream:\s*(.+?)\s+FOUND/);
    if (found) return { clean: false, signature: found[1] ?? 'unknown' };
    throw new Error(`clamav scan error: ${reply.trim()}`);
  }

  private instream(bytes: Buffer): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: this.opts.host, port: this.opts.port });
      const chunks: Buffer[] = [];
      const fail = (err: Error) => {
        socket.destroy();
        reject(err);
      };
      socket.setTimeout(this.timeoutMs, () => fail(new Error('clamav timeout')));
      socket.on('error', fail);
      socket.on('data', (d) => chunks.push(d));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        for (let off = 0; off < bytes.length; off += this.chunkSize) {
          const slice = bytes.subarray(off, off + this.chunkSize);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(slice.length, 0);
          socket.write(len);
          socket.write(slice);
        }
        // Zero-length chunk terminates the stream.
        socket.write(Buffer.from([0, 0, 0, 0]));
      });
    });
  }

  private command(cmd: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: this.opts.host, port: this.opts.port });
      const chunks: Buffer[] = [];
      const fail = (err: Error) => {
        socket.destroy();
        reject(err);
      };
      socket.setTimeout(this.timeoutMs, () => fail(new Error('clamav timeout')));
      socket.on('error', fail);
      socket.on('data', (d) => chunks.push(d));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.on('connect', () => socket.write(cmd));
    });
  }
}
