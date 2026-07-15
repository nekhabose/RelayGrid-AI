import type { z } from 'zod';

/** A model completion request routed through the gateway. */
export interface CompletionRequest {
  /** Registered prompt id (spec §37.4) — prompts are versioned, not inline. */
  promptId: string;
  system?: string;
  user: string;
  /** Tenant model policy hook (spec §26.2): overrides default routing. */
  tenantId: string;
  maxTokens?: number;
  temperature?: number;
}

export interface CompletionResult {
  text: string;
  provider: string;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
  latencyMs: number;
}

/** A pluggable model provider (Anthropic, OpenAI, mock). */
export interface ModelProvider {
  readonly name: string;
  readonly model: string;
  complete(request: CompletionRequest): Promise<Omit<CompletionResult, 'provider' | 'model'>>;
}

/**
 * Structured-output request: the gateway forces the model to satisfy `schema`
 * and validates the result, so callers never parse free-form text (spec §26.3,
 * §26.7 — authoritative facts never come from unvalidated model output).
 */
export interface StructuredRequest<T> extends CompletionRequest {
  /** Input is `unknown` — the schema validates raw parsed model output, and this
   *  also admits schemas with defaults/transforms (input type ≠ output type). */
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
}
