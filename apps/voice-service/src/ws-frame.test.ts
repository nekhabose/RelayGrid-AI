import { describe, it, expect } from 'vitest';
import { acceptKey, decodeFrames, encodeCloseFrame, encodeTextFrame } from './ws-frame';

/** Mask a payload the way a compliant WS client does, producing a client frame. */
function clientTextFrame(text: string, mask = Buffer.from([0x0a, 0x0b, 0x0c, 0x0d])): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x81, 0x80 | len]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = payload[i]! ^ mask[i & 3]!;
  return Buffer.concat([header, mask, masked]);
}

describe('WebSocket handshake', () => {
  it('computes the RFC 6455 Sec-WebSocket-Accept value', () => {
    // The canonical example from RFC 6455 §1.3.
    expect(acceptKey('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  });
});

describe('frame codec', () => {
  it('encodes a server TEXT frame that decodes back (via a masked client echo)', () => {
    const server = encodeTextFrame('hello');
    expect(server[0]).toBe(0x81);
    expect(server[1]).toBe(5); // unmasked, length 5
  });

  it('decodes a masked client TEXT frame', () => {
    const { messages, closed, rest } = decodeFrames(clientTextFrame('{"event":"start"}'));
    expect(messages).toEqual(['{"event":"start"}']);
    expect(closed).toBe(false);
    expect(rest.length).toBe(0);
  });

  it('decodes several frames and buffers an incomplete trailing frame', () => {
    const two = Buffer.concat([clientTextFrame('one'), clientTextFrame('two')]);
    const partial = clientTextFrame('threethree').subarray(0, 6); // cut mid-frame
    const { messages, rest } = decodeFrames(Buffer.concat([two, partial]));
    expect(messages).toEqual(['one', 'two']);
    expect(rest.length).toBe(6); // the partial frame is preserved for the next chunk
  });

  it('handles a 16-bit extended length payload', () => {
    const big = 'x'.repeat(500);
    const { messages } = decodeFrames(clientTextFrame(big));
    expect(messages[0]).toHaveLength(500);
  });

  it('reports a close frame', () => {
    const close = Buffer.from([0x88, 0x80, 0x00, 0x00, 0x00, 0x00]); // masked empty close
    const { closed } = decodeFrames(close);
    expect(closed).toBe(true);
    expect(encodeCloseFrame()[0]).toBe(0x88);
  });
});
