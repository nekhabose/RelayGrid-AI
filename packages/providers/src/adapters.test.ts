import { createServer as createHttp, type Server as HttpServer, type IncomingMessage } from 'node:http';
import { createServer as createTcp, type Server as TcpServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { CircuitBreaker } from './circuit-breaker';
import { HttpError } from './http';
import { TwilioSmsProvider, TwilioTelephonyProvider, TwilioWhatsAppProvider } from './twilio';
import { HttpEmailProvider } from './email';
import { FmcsaComplianceProvider, HttpInsuranceVerifier } from './verification';
import { S3ObjectStore } from './s3';
import { ClamAvScanner } from './clamav';
import { HttpLoadBoardProvider, HttpEdiTransport, HttpTelematicsProvider } from './ingest';
import { HttpMapsProvider } from './maps';

/**
 * G2.2–G2.8 proof: every vendor adapter speaks its real wire format and is
 * exercised against a local fake server (HTTP, or a fake clamd over TCP) — no
 * vendor account required, exactly how a sandbox integration test would run.
 */

const servers: Array<{ close: () => void }> = [];
afterEach(() => {
  while (servers.length) servers.pop()!.close();
});

interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

async function http(
  handler: (rec: Recorded) => { status: number; headers?: Record<string, string>; body: string },
): Promise<{ url: string; calls: Recorded[]; server: HttpServer }> {
  const calls: Recorded[] = [];
  const server = createHttp((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const rec: Recorded = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: raw };
      calls.push(rec);
      const { status, headers, body } = handler(rec);
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(body);
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as { port: number }).port;
  servers.push({ close: () => server.close() });
  return { url: `http://127.0.0.1:${port}`, calls, server };
}

describe('Twilio adapters (G2.2/G2.3)', () => {
  it('places a call with basic auth + form body and maps status', async () => {
    const fake = await http(() => ({ status: 201, body: JSON.stringify({ sid: 'CA123', status: 'queued' }) }));
    const provider = new TwilioTelephonyProvider({ accountSid: 'AC1', authToken: 'tok', baseUrl: fake.url });
    const handle = await provider.placeCall({ to: '+15551112222', from: '+15553334444', correlationId: 'c1' });
    expect(handle).toEqual({ callId: 'CA123', status: 'initiated' });
    const call = fake.calls[0]!;
    expect(call.url).toBe('/2010-04-01/Accounts/AC1/Calls.json');
    expect(call.headers['authorization']).toBe(`Basic ${Buffer.from('AC1:tok').toString('base64')}`);
    expect(call.body).toContain('To=%2B15551112222');
  });

  it('sends SMS and returns the message sid', async () => {
    const fake = await http(() => ({ status: 201, body: JSON.stringify({ sid: 'SM9' }) }));
    const sms = new TwilioSmsProvider({ accountSid: 'AC1', authToken: 'tok', baseUrl: fake.url });
    const res = await sms.send({ to: '+1', from: '+2', body: 'hi', correlationId: 'c' });
    expect(res.messageId).toBe('SM9');
    expect(fake.calls[0]!.body).toContain('Body=hi');
  });

  it('sends WhatsApp with the whatsapp: address scheme', async () => {
    const fake = await http(() => ({ status: 201, body: JSON.stringify({ sid: 'WA1' }) }));
    const wa = new TwilioWhatsAppProvider({ accountSid: 'AC1', authToken: 'tok', baseUrl: fake.url });
    await wa.send({ to: '+15551112222', from: '+15553334444', body: 'hi', correlationId: 'c' });
    expect(decodeURIComponent(fake.calls[0]!.body)).toContain('To=whatsapp:+15551112222');
  });
});

describe('HttpEmailProvider (G2.4)', () => {
  it('POSTs a transactional email and returns the message id', async () => {
    const fake = await http((rec) => {
      expect(JSON.parse(rec.body).Subject).toBe('Re: quote');
      return { status: 200, body: JSON.stringify({ MessageID: 'msg-1' }) };
    });
    const email = new HttpEmailProvider({ apiKey: 'k', endpoint: `${fake.url}/email` });
    const res = await email.send({ to: 'a@b.com', from: 'ops@r.com', subject: 'Re: quote', body: 'x', correlationId: 'c' });
    expect(res.messageId).toBe('msg-1');
    expect(fake.calls[0]!.headers['authorization']).toBe('Bearer k');
  });
});

describe('Verification feeds (G2.6)', () => {
  it('FMCSA maps allowedToOperate + oosDate to authority status', async () => {
    const fake = await http(() => ({
      status: 200,
      body: JSON.stringify({
        content: { carrier: { legalName: 'ACME LLC', allowedToOperate: 'Y', carrierOperation: { carrierOperationDesc: 'Interstate' }, oosDate: null } },
      }),
    }));
    const fmcsa = new FmcsaComplianceProvider({ webKey: 'wk', baseUrl: fake.url });
    const status = await fmcsa.lookupAuthority('MC-123456');
    expect(status).toMatchObject({ active: true, legalName: 'ACME LLC', outOfService: false, authorityType: 'Interstate' });
    expect(fake.calls[0]!.url).toContain('/carriers/docket-number/123456?webKey=wk');
  });

  it('FMCSA marks an out-of-service carrier inactive-signalled', async () => {
    const fake = await http(() => ({
      status: 200,
      body: JSON.stringify({ content: { carrier: { allowedToOperate: 'N', oosDate: '2025-01-01' } } }),
    }));
    const fmcsa = new FmcsaComplianceProvider({ webKey: 'wk', baseUrl: fake.url });
    const status = await fmcsa.lookupAuthority('MC-9');
    expect(status.active).toBe(false);
    expect(status.outOfService).toBe(true);
  });

  it('insurance verifier returns coverage + expiry', async () => {
    const fake = await http(() => ({
      status: 200,
      body: JSON.stringify({ active: true, cargoCoverageCents: 10000_00, liabilityCoverageCents: 1000000_00, expiresOn: '2027-01-01' }),
    }));
    const ins = new HttpInsuranceVerifier({ apiKey: 'k', baseUrl: fake.url });
    const status = await ins.verify('MC-1');
    expect(status).toMatchObject({ active: true, cargoCoverageCents: 1000000, expiresOn: '2027-01-01' });
  });
});

describe('S3ObjectStore SigV4 (G2.5)', () => {
  it('PUTs bytes with an AWS4-HMAC-SHA256 signature and returns an s3 uri', async () => {
    const stored: Record<string, Buffer> = {};
    const fake = await http((rec) => {
      stored[rec.url] = Buffer.from(rec.body);
      expect(rec.method).toBe('PUT');
      expect(rec.headers['authorization']).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIA/);
      expect(rec.headers['x-amz-content-sha256']).toBeTruthy();
      return { status: 200, body: '' };
    });
    const s3 = new S3ObjectStore({
      region: 'us-east-1', bucket: 'docs', accessKeyId: 'AKIATEST', secretAccessKey: 'secret',
      endpoint: fake.url, now: () => 1_700_000_000_000,
    });
    const res = await s3.put({ key: 'tenant-1/pod.pdf', body: Buffer.from('%PDF-1.7 bytes'), contentType: 'application/pdf' });
    expect(res.uri).toBe('s3://docs/tenant-1/pod.pdf');
    expect(stored['/docs/tenant-1/pod.pdf']?.toString()).toBe('%PDF-1.7 bytes');
  });

  it('signedGetUrl produces a query-signed presigned URL', async () => {
    const s3 = new S3ObjectStore({
      region: 'us-east-1', bucket: 'docs', accessKeyId: 'AKIATEST', secretAccessKey: 'secret',
      endpoint: 'https://s3.example', now: () => 1_700_000_000_000,
    });
    const url = await s3.signedGetUrl('tenant-1/pod.pdf', 300);
    expect(url).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    expect(url).toContain('X-Amz-Expires=300');
    expect(url).toMatch(/X-Amz-Signature=[0-9a-f]{64}$/);
  });
});

describe('ClamAvScanner INSTREAM (G2.5)', () => {
  // Minimal fake clamd: reads INSTREAM chunks, replies OK unless bytes contain EICAR.
  function fakeClamd(): Promise<{ host: string; port: number }> {
    const server: TcpServer = createTcp((socket) => {
      const chunks: Buffer[] = [];
      let started = false;
      socket.on('data', (data) => {
        let buf = data;
        if (!started) {
          const nul = buf.indexOf(0);
          const cmd = buf.subarray(0, nul).toString();
          if (cmd.includes('PING')) {
            socket.end('PONG\0');
            return;
          }
          started = true;
          buf = buf.subarray(nul + 1); // skip "zINSTREAM\0"
        }
        // Parse length-prefixed chunks; a zero-length terminates.
        let off = 0;
        while (off + 4 <= buf.length) {
          const len = buf.readUInt32BE(off);
          off += 4;
          if (len === 0) {
            const body = Buffer.concat(chunks).toString();
            const reply = body.includes('EICAR') ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0';
            socket.end(reply);
            return;
          }
          chunks.push(buf.subarray(off, off + len));
          off += len;
        }
      });
    });
    return new Promise((resolve) => {
      server.listen(0, () => {
        servers.push({ close: () => server.close() });
        resolve({ host: '127.0.0.1', port: (server.address() as { port: number }).port });
      });
    });
  }

  it('reports a clean file', async () => {
    const clamd = await fakeClamd();
    const scanner = new ClamAvScanner(clamd);
    expect(await scanner.scan(Buffer.from('a normal PDF'))).toEqual({ clean: true, signature: null });
  });

  it('reports an infected file with its signature', async () => {
    const clamd = await fakeClamd();
    const scanner = new ClamAvScanner(clamd);
    const result = await scanner.scan(Buffer.from('X5O!P%@EICAR-STANDARD-ANTIVIRUS-TEST-FILE'));
    expect(result.clean).toBe(false);
    expect(result.signature).toContain('Eicar');
  });
});

describe('Ingest adapters (G2.8)', () => {
  it('load board normalizes postings', async () => {
    const fake = await http(() => ({
      status: 200,
      body: JSON.stringify({
        loads: [{ id: 'EXT1', equipment: 'dry_van', origin: { city: 'Chicago', state: 'IL' }, destination: { city: 'Dallas', state: 'TX' }, pickupWindow: '2026-08-01', deliveryWindow: '2026-08-03', weightLbs: 42000, rateCents: 210000 }],
      }),
    }));
    const board = new HttpLoadBoardProvider({ apiKey: 'k', baseUrl: fake.url });
    const loads = await board.fetchLoads({ equipment: 'dry_van' });
    expect(loads[0]).toMatchObject({ externalId: 'EXT1', originState: 'IL', destState: 'TX', offeredRateCents: 210000 });
  });

  it('EDI transport receives + sends interchanges', async () => {
    const fake = await http((rec) => {
      if (rec.url === '/inbound') return { status: 200, body: JSON.stringify({ messages: [{ id: 'm1', payload: 'ISA*...' }] }) };
      return { status: 200, headers: { 'x-transport-id': 't-9' }, body: '' };
    });
    const transport = new HttpEdiTransport({ apiKey: 'k', baseUrl: fake.url });
    expect(await transport.receive()).toEqual([{ transportId: 'm1', payload: 'ISA*...' }]);
    expect((await transport.send({ partnerId: 'P1', payload: 'ISA*990' })).transportId).toBe('t-9');
  });

  it('telematics returns normalized positions', async () => {
    const fake = await http(() => ({
      status: 200,
      body: JSON.stringify({ positions: [{ ref: 'S1', lat: 41.8, lng: -87.6, speedMph: 62, recordedAt: '2026-08-01T12:00:00Z' }] }),
    }));
    const tel = new HttpTelematicsProvider({ apiKey: 'k', baseUrl: fake.url });
    const positions = await tel.positions(['S1']);
    expect(positions[0]).toMatchObject({ shipmentRef: 'S1', lat: 41.8, speedMph: 62 });
  });
});

describe('HttpMapsProvider (G2.8)', () => {
  it('geocodes and computes great-circle distance', async () => {
    const fake = await http(() => ({
      status: 200,
      body: JSON.stringify({ features: [{ center: [-87.6, 41.8], place_name: 'Chicago, IL' }] }),
    }));
    const maps = new HttpMapsProvider({ apiKey: 'k', geocodeUrl: `${fake.url}/geocode/{q}.json?key={key}` });
    const chicago = await maps.geocode('Chicago');
    expect(chicago).toMatchObject({ lat: 41.8, lng: -87.6, normalized: 'Chicago, IL' });
    const dallas = { lat: 32.8, lng: -96.8, normalized: 'Dallas' };
    const miles = await maps.distanceMiles(chicago, dallas);
    expect(miles).toBeGreaterThan(750);
    expect(miles).toBeLessThan(850);
  });
});

describe('circuit breaker over a failing adapter (spec §33.3)', () => {
  it('opens after repeated provider failures and fast-fails', async () => {
    const fake = await http(() => ({ status: 500, body: '{}' }));
    const sms = new TwilioSmsProvider({ accountSid: 'AC1', authToken: 't', baseUrl: fake.url });
    const breaker = new CircuitBreaker({ failureThreshold: 3 });
    const attempt = () => breaker.execute(() => sms.send({ to: '+1', from: '+2', body: 'x', correlationId: 'c' }));
    for (let i = 0; i < 3; i += 1) await expect(attempt()).rejects.toBeInstanceOf(HttpError);
    expect(breaker.currentState()).toBe('open');
    await expect(attempt()).rejects.toThrow('Circuit is open');
  });
});
