import type { Logger } from '@relaygrid/contracts';
import type { CompletionRequest, CompletionResult, ModelProvider, StructuredRequest } from './types';
import { PromptRegistry } from './prompt-registry';
import { redact } from './redaction';
import { costOf } from './pricing';
import { OnlineEvaluator, type OnlineSignals } from './evaluation';

/** A single model call's usage, surfaced to the metrics pipeline (Phase G4). */
export interface UsageEvent {
  provider: string;
  model: string;
  promptId: string;
  tenantId: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  costUsd: number;
}

export interface GatewayOptions {
  primary: ModelProvider;
  /** Ordered fallbacks tried when the primary throws (spec §26.2, §33.3). */
  fallbacks?: ModelProvider[];
  registry: PromptRegistry;
  logger?: Logger;
  /** Phase G4: observe every model call for metrics/telemetry (cost, tokens). */
  onUsage?: (event: UsageEvent) => void;
}

export interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalLatencyMs: number;
  /** Accumulated model spend in USD (Phase G4, §35.2). */
  costUsd: number;
}

export interface ModelUsageBreakdown extends UsageTotals {
  model: string;
  provider: string;
}

/**
 * The single choke point for all model access (plan: "all model calls go
 * through the gateway — no direct SDK calls from feature code"). Provides
 * routing + fallback, cost/latency tracking, PII redaction, prompt-version
 * resolution, and — critically — schema-validated structured outputs.
 *
 * Phase G4 adds production telemetry: per-call USD cost (via {@link costOf}), a
 * per-model usage breakdown, and a built-in {@link OnlineEvaluator} that records
 * §37.2 signals automatically — every completion is an interaction; every
 * structured-output schema failure is a hallucination caught at the boundary.
 */
export class ModelGateway {
  private readonly usage: UsageTotals = {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalLatencyMs: 0,
    costUsd: 0,
  };
  private readonly perModel = new Map<string, ModelUsageBreakdown>();
  private readonly onlineEval = new OnlineEvaluator();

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
        const cost = costOf(provider.model, partial.usage);

        this.usage.calls += 1;
        this.usage.inputTokens += partial.usage.inputTokens;
        this.usage.outputTokens += partial.usage.outputTokens;
        this.usage.totalLatencyMs += latencyMs;
        this.usage.costUsd += cost;
        this.accumulateModel(provider, partial.usage, latencyMs, cost);
        this.onlineEval.record({ interactions: 1 });

        this.options.onUsage?.({
          provider: provider.name,
          model: provider.model,
          promptId: request.promptId,
          tenantId: request.tenantId,
          inputTokens: partial.usage.inputTokens,
          outputTokens: partial.usage.outputTokens,
          latencyMs,
          costUsd: cost,
        });

        return { ...partial, provider: provider.name, model: provider.model, latencyMs };
      } catch (err) {
        lastError = err;
        this.onlineEval.record({ toolFailures: 1 });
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
   * A schema failure is recorded as a §37.2 hallucination signal.
   */
  async structured<T>(request: StructuredRequest<T>): Promise<{ data: T; result: CompletionResult }> {
    const result = await this.complete(request);
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.text);
    } catch {
      this.onlineEval.record({ hallucinations: 1 });
      throw new Error(`Model output for ${request.promptId} was not valid JSON`);
    }
    const validation = request.schema.safeParse(parsed);
    if (!validation.success) {
      this.onlineEval.record({ hallucinations: 1 });
      throw new Error(
        `Model output for ${request.promptId} failed schema validation: ${validation.error.message}`,
      );
    }
    return { data: validation.data, result };
  }

  private accumulateModel(
    provider: ModelProvider,
    usage: { inputTokens: number; outputTokens: number },
    latencyMs: number,
    cost: number,
  ): void {
    const key = `${provider.name}:${provider.model}`;
    const existing =
      this.perModel.get(key) ??
      ({
        model: provider.model,
        provider: provider.name,
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalLatencyMs: 0,
        costUsd: 0,
      } satisfies ModelUsageBreakdown);
    existing.calls += 1;
    existing.inputTokens += usage.inputTokens;
    existing.outputTokens += usage.outputTokens;
    existing.totalLatencyMs += latencyMs;
    existing.costUsd += cost;
    this.perModel.set(key, existing);
  }

  usageTotals(): Readonly<UsageTotals> {
    return this.usage;
  }

  usageBreakdown(): ModelUsageBreakdown[] {
    return [...this.perModel.values()];
  }

  /** Record a §37.2 online signal from a production event (booking, transfer, …). */
  recordOnline(partial: Partial<OnlineSignals>): void {
    this.onlineEval.record(partial);
  }

  online(): { signals: OnlineSignals; rates: ReturnType<OnlineEvaluator['rates']> } {
    return { signals: this.onlineEval.snapshot(), rates: this.onlineEval.rates() };
  }
}
