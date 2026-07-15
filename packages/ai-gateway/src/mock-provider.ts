import type { CompletionRequest, CompletionResult, ModelProvider } from './types';

/**
 * Deterministic mock provider for local dev, tests, and offline evals. Returns a
 * scripted response per promptId (or echoes the input), with no network or keys
 * required. Real providers (Anthropic default, OpenAI fallback) implement the
 * same interface.
 */
export class MockModelProvider implements ModelProvider {
  readonly name = 'mock';
  readonly model = 'mock-1';

  constructor(private readonly scripted: Record<string, string> = {}) {}

  async complete(
    request: CompletionRequest,
  ): Promise<Omit<CompletionResult, 'provider' | 'model'>> {
    const text = this.scripted[request.promptId] ?? request.user;
    return {
      text,
      usage: {
        inputTokens: request.user.length,
        outputTokens: text.length,
      },
      latencyMs: 0,
    };
  }
}
