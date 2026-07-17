/**
 * Model pricing (Phase G4 — spec §35.2 model-cost dashboard, §36.4 cost metric).
 * The gap audit found token usage was counted but never converted to dollars, so
 * the model-cost signal had nothing behind it. This table maps a model id to its
 * public per-million-token price; `costOf` turns a usage record into USD so the
 * gateway can accumulate per-model/per-tenant cost and feed the metrics registry
 * and the release-gate cost dimension.
 *
 * Prices are in USD per 1,000,000 tokens and are configuration, not a contract —
 * update them as vendor pricing changes. An unknown model falls back to the
 * conservative `default` entry; the hermetic `mock` model is free.
 */
export interface ModelPrice {
  /** USD per 1M input tokens. */
  inputPerMillion: number;
  /** USD per 1M output tokens. */
  outputPerMillion: number;
}

export const MODEL_PRICING: Record<string, ModelPrice> = {
  'claude-opus-4-8': { inputPerMillion: 15, outputPerMillion: 75 },
  'claude-sonnet-5': { inputPerMillion: 3, outputPerMillion: 15 },
  'claude-haiku-4-5-20251001': { inputPerMillion: 0.8, outputPerMillion: 4 },
  'gpt-4o': { inputPerMillion: 2.5, outputPerMillion: 10 },
  'gpt-4o-mini': { inputPerMillion: 0.15, outputPerMillion: 0.6 },
  // Groq (OpenAI-compatible endpoint) — public per-1M-token list prices.
  'llama-3.3-70b-versatile': { inputPerMillion: 0.59, outputPerMillion: 0.79 },
  'llama-3.1-8b-instant': { inputPerMillion: 0.05, outputPerMillion: 0.08 },
  'openai/gpt-oss-120b': { inputPerMillion: 0.15, outputPerMillion: 0.75 },
  'openai/gpt-oss-20b': { inputPerMillion: 0.1, outputPerMillion: 0.5 },
  'moonshotai/kimi-k2-instruct': { inputPerMillion: 1, outputPerMillion: 3 },
  mock: { inputPerMillion: 0, outputPerMillion: 0 },
  'mock-1': { inputPerMillion: 0, outputPerMillion: 0 },
  default: { inputPerMillion: 5, outputPerMillion: 15 },
};

export function priceFor(model: string): ModelPrice {
  return MODEL_PRICING[model] ?? MODEL_PRICING.default!;
}

/** Cost in USD of a single completion's token usage. */
export function costOf(model: string, usage: { inputTokens: number; outputTokens: number }): number {
  const price = priceFor(model);
  return (
    (usage.inputTokens / 1_000_000) * price.inputPerMillion +
    (usage.outputTokens / 1_000_000) * price.outputPerMillion
  );
}
