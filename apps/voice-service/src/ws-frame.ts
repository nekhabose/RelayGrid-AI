import { createHash } from 'node:crypto';

/**
 * A minimal, dependency-free WebSocket (RFC 6455) frame codec — enough to serve
 * Twilio Media Streams, which exchanges small, unfragmented JSON TEXT frames.
 * Kept dependency-free on purpose, matching the `twilio.ts`/`deepgram.ts`
 * adapters (no vendor/runtime SDK). The pieces here are pure and unit-tested; the
 * socket plumbing that uses them lives in `server.ts`.
 */

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** Compute the `Sec-WebSocket-Accept` response value for the handshake. */
export function acceptKey(secWebSocketKey: string): string {
  return createHash('sha1').update(secWebSocketKey + WS_GUID).digest('base64');
}

/** Encode a server→client TEXT frame (unmasked, FIN set). */
export function encodeTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 0x10000) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** Encode a server→client CLOSE frame. */
export function encodeCloseFrame(): Buffer {
  return Buffer.from([0x88, 0x00]);
}

export interface DecodedFrames {
  /** Complete TEXT messages decoded from the buffer. */
  messages: string[];
  /** True if a CLOSE frame was seen. */
  closed: boolean;
  /** Bytes of an incomplete trailing frame, to prepend to the next chunk. */
  rest: Buffer;
}

/**
 * Decode as many complete client→server frames as `buf` contains. Client frames
 * are always masked (RFC 6455 §5.3). Control frames other than close are ignored;
 * TEXT/continuation payloads are returned as UTF-8 strings. Any incomplete
 * trailing frame is returned in `rest` for the caller to buffer.
 */
export function decodeFrames(buf: Buffer): DecodedFrames {
  const messages: string[] = [];
  let closed = false;
  let offset = 0;

  while (offset + 2 <= buf.length) {
    const b0 = buf[offset]!;
    const b1 = buf[offset + 1]!;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let p = offset + 2;

    if (len === 126) {
      if (p + 2 > buf.length) break;
      len = buf.readUInt16BE(p);
      p += 2;
    } else if (len === 127) {
      if (p + 8 > buf.length) break;
      len = Number(buf.readBigUInt64BE(p));
      p += 8;
    }

    let mask: Buffer | null = null;
    if (masked) {
      if (p + 4 > buf.length) break;
      mask = buf.subarray(p, p + 4);
      p += 4;
    }

    if (p + len > buf.length) break; // frame not fully arrived yet

    let payload = buf.subarray(p, p + len);
    if (mask) {
      const unmasked = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) unmasked[i] = payload[i]! ^ mask[i & 3]!;
      payload = unmasked;
    }
    p += len;
    offset = p;

    if (opcode === 0x8) {
      closed = true;
      break;
    }
    if (opcode === 0x1 || opcode === 0x0) {
      messages.push(payload.toString('utf8'));
    }
    // 0x9 ping / 0xA pong are ignored — Twilio does not rely on them here.
  }

  return { messages, closed, rest: buf.subarray(offset) };
}
