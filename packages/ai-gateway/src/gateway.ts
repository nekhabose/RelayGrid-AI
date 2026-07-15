import type { Logger } from '@relaygrid/contracts';
import type { CompletionRequest, CompletionResult, ModelProvider, StructuredRequest } from './types';
import { PromptRegistry } from './prompt-registry';
import { redact } from './redaction';

export interface GatewayOptions {
  primary: ModelProvider;
  /** Ordered fallbacks tried when the primary throws (spec §26.2, §33.3). */
  fallbacks?: ModelProvider[];
  registry: PromptRegistry;
  logger?: Logger;
}

export interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalLatencyMs: number;
}

/**
 * The single choke point for all model access (plan: "all model calls go
 * through the gateway — no direct SDK calls from feature code"). Provides
 * routing + fallback, cost/latency tracking, PII redaction, prompt-version
 * resolution, and — critically — schema-validated structured outputs.
 */
export class ModelGateway {
  private readonly usage: UsageTotals = {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalLatencyMs: 0,
  };

  constructor(private readonly options: GatewayOptions) {}

  private chain(): ModelProvider[] {
    return [this.options.primary, ...(this.options.fallbacks ?? [])];
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    // Enforce that prompts are registered/versioned before use (spec §37.4).
    this.options.registry.resolve(request.promptId);
    const safeRequest: CompletionRequest = { ...request, user: redact(request.user) };

    let lastError: unknown;
    for (const provider of this.chain()) {
      try {
        const started = Date.now();
        const partial = await provider.complete(safeRequest);
        const latencyMs = partial.latencyMs || Date.now() - started;
        this.usage.calls += 1;
        this.usage.inputTokens += partial.usage.inputTokens;
        this.usage.outputTokens += partial.usage.outputTokens;
        this.usage.totalLatencyMs += latencyMs;
        return { ...partial, provider: provider.name, model: provider.model, latencyMs };
      } catch (err) {
        lastError = err;
        this.options.logger?.warn('model provider failed, trying fallback', {
          provider: provider.name,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    throw new Error(
      `All model providers failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    );
  }

  /**
   * Structured output with schema validation. If the model returns anything that
   * does not satisfy `schema`, this throws rather than handing unvalidated data
   * to the caller — the core defense against hallucinated transactional facts.
   */
  async structured<T>(request: StructuredRequest<T>): Promise<{ data: T; result: CompletionResult }> {
    const result = await this.complete(request);
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.text);
    } catch {
      throw new Error(`Model output for ${request.promptId} was not valid JSON`);
    }
    const validation = request.schema.safeParse(parsed);
    if (!validation.success) {
      throw new Error(
        `Model output for ${request.promptId} failed schema validation: ${validation.error.message}`,
      );
    }
    return { data: validation.data, result };
  }

  usageTotals(): Readonly<UsageTotals> {
    return this.usage;
  }
}
