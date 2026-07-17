import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SilenceSegmenter } from './media-pump';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('SilenceSegmenter', () => {
  it('flushes buffered audio as one utterance after the silence gap', () => {
    const utterances: Buffer[] = [];
    const seg = new SilenceSegmenter((audio) => utterances.push(audio), 800);

    seg.push(Buffer.from([0x01]).toString('base64'));
    seg.push(Buffer.from([0x02]).toString('base64'));
    expect(utterances).toHaveLength(0); // still talking

    vi.advanceTimersByTime(800);
    expect(utterances).toHaveLength(1);
    expect([...utterances[0]!]).toEqual([0x01, 0x02]);
  });

  it('resets the timer on each frame so mid-speech pauses do not split', () => {
    const utterances: Buffer[] = [];
    const seg = new SilenceSegmenter((audio) => utterances.push(audio), 800);
    seg.push(Buffer.from([0x01]).toString('base64'));
    vi.advanceTimersByTime(500);
    seg.push(Buffer.from([0x02]).toString('base64')); // resets the countdown
    vi.advanceTimersByTime(500);
    expect(utterances).toHaveLength(0);
    vi.advanceTimersByTime(300);
    expect(utterances).toHaveLength(1);
  });

  it('dispose() cancels a pending flush', () => {
    const utterances: Buffer[] = [];
    const seg = new SilenceSegmenter((audio) => utterances.push(audio), 800);
    seg.push(Buffer.from([0x01]).toString('base64'));
    seg.dispose();
    vi.advanceTimersByTime(2000);
    expect(utterances).toHaveLength(0);
  });
});
