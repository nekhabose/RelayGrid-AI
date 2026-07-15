import { describe, it, expect } from 'vitest';
import { CallExtractionSchema, extractionToQuote, type CallExtraction } from './voice';

function extraction(overrides: Partial<CallExtraction> = {}): CallExtraction {
  return CallExtractionSchema.parse({
    outcome: 'counteroffer',
    rateCents: 210_000,
    availableDate: null,
    equipmentConfirmed: true,
    confidence: 0.9,
    notes: '',
    ...overrides,
  });
}

describe('voice call extraction (§15.6 / §26.3)', () => {
  it('rejects a non-integer or non-positive rate at the schema boundary', () => {
    expect(CallExtractionSchema.safeParse({ ...extraction(), rateCents: -5 }).success).toBe(false);
    expect(CallExtractionSchema.safeParse({ ...extraction(), rateCents: 1.5 }).success).toBe(false);
    expect(CallExtractionSchema.safeParse({ ...extraction(), confidence: 2 }).success).toBe(false);
  });

  it('defaults notes to empty and accepts a null rate', () => {
    const e = CallExtractionSchema.parse({
      outcome: 'no_answer',
      rateCents: null,
      availableDate: null,
      equipmentConfirmed: null,
      confidence: 0.1,
    });
    expect(e.notes).toBe('');
    expect(e.rateCents).toBeNull();
  });
});

describe('extractionToQuote — §26.7 no-invented-facts guardrail', () => {
  it('passes through a quoted rate on a quotable outcome', () => {
    expect(extractionToQuote(extraction({ outcome: 'counteroffer', rateCents: 210_000 }))).toBe(210_000);
    expect(extractionToQuote(extraction({ outcome: 'interested', rateCents: 195_000 }))).toBe(195_000);
    expect(extractionToQuote(extraction({ outcome: 'booked', rateCents: 200_000 }))).toBe(200_000);
  });

  it('returns null when no rate was actually quoted, even if interested', () => {
    expect(extractionToQuote(extraction({ outcome: 'interested', rateCents: null }))).toBeNull();
  });

  it('never yields a rate on non-quotable outcomes', () => {
    for (const outcome of ['no_answer', 'voicemail', 'not_interested', 'opt_out', 'technical_failure'] as const) {
      // Even if the transcript hallucinated a number, a non-quotable outcome drops it.
      expect(extractionToQuote(extraction({ outcome, rateCents: 999_999 }))).toBeNull();
    }
  });
});
