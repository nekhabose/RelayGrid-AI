import type { CompletionRequest, CompletionResult, ModelProvider } from './types';

/**
 * Real model providers (Workstream G2.1). Each implements the same `ModelProvider`
 * port the mock does, so the `ModelGateway` — with its fallback chain, redaction,
 * prompt registry, structured-output validation, and usage accounting — is
 * unchanged. Concrete SDKs are deliberately avoided: both providers speak their
 * public HTTP APIs directly through the platform `fetch`, so the package stays
 * dependency-free and the request/response shape is exercisable against a local
 * fake server in tests (no vendor account required in CI).
 *
 * The gateway is the single choke point (plan: "no direct SDK calls from feature
 * code"); these are the only classes that touch a vendor endpoint.
 */

export interface HttpProviderOptions {
  apiKey: string;
  model: string;
  /** Override the API base (defaults to the vendor's; a fake server in tests). */
  baseUrl?: string;
  /** Per-call timeout; a hung provider must not pin a worker (spec §33.3). */
  timeoutMs?: number;
  /** Injectable fetch for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

class ProviderHttpError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    body: string,
  ) {
    super(`${provider} HTTP ${status}: ${body.slice(0, 300)}`);
    this.name = 'ProviderHttpError';
  }
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  opts: { provider: string; timeoutMs: number; fetchImpl: typeof fetch },
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    const res = await opts.fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new ProviderHttpError(opts.provider, res.status, text);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${opts.provider} returned non-JSON body`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Anthropic Messages API adapter (the platform default — the latest Claude models
 * are the intended primary). Maps the gateway's system/user prompt onto the
 * Messages schema and reads token usage back for cost accounting.
 */
export class AnthropicModelProvider implements ModelProvider {
  readonly name = 'anthropic';
  readonly model: string;
  private readonly opts: Required<Omit<HttpProviderOptions, 'model'>>;

  constructor(options: HttpProviderOptions) {
    this.model = options.model;
    this.opts = {
      apiKey: options.apiKey,
      baseUrl: options.baseUrl ?? 'https://api.anthropic.com',
      timeoutMs: options.timeoutMs ?? 30_000,
      fetchImpl: options.fetchImpl ?? fetch,
    };
  }

  async complete(request: CompletionRequest): Promise<Omit<CompletionResult, 'provider' | 'model'>> {
    const started = Date.now();
    const payload = {
      model: this.model,
      max_tokens: request.maxTokens ?? 1024,
      temperature: request.temperature ?? 0,
      ...(request.system ? { system: request.system } : {}),
      messages: [{ role: 'user', content: request.user }],
    };
    const json = (await postJson(
      `${this.opts.baseUrl}/v1/messages`,
      { 'x-api-key': this.opts.apiKey, 'anthropic-version': '2023-06-01' },
      payload,
      { provider: this.name, timeoutMs: this.opts.timeoutMs, fetchImpl: this.opts.fetchImpl },
    )) as {
      content?: { type: string; text?: string }[];
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text = (json.content ?? [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('');
    return {
      text,
      usage: {
        inputTokens: json.usage?.input_tokens ?? request.user.length,
        outputTokens: json.usage?.output_tokens ?? text.length,
      },
      latencyMs: Date.now() - started,
    };
  }
}

/**
 * OpenAI-compatible Chat Completions adapter. OpenAI, Groq, Together, Fireworks,
 * vLLM, and most self-hosted gateways all speak the identical `/v1/chat/completions`
 * request/response shape, so one implementation serves them all — the only
 * differences are the provider name (for cost/metric attribution), the API base,
 * and the model id. Concrete subclasses fix the first two.
 */
export class OpenAiCompatibleProvider implements ModelProvider {
  readonly name: string;
  readonly model: string;
  private readonly opts: Required<Omit<HttpProviderOptions, 'model'>>;

  constructor(name: string, defaultBaseUrl: string, options: HttpProviderOptions) {
    this.name = name;
    this.model = options.model;
    this.opts = {
      apiKey: options.apiKey,
      baseUrl: options.baseUrl ?? defaultBaseUrl,
      timeoutMs: options.timeoutMs ?? 30_000,
      fetchImpl: options.fetchImpl ?? fetch,
    };
  }

  async complete(request: CompletionRequest): Promise<Omit<CompletionResult, 'provider' | 'model'>> {
    const started = Date.now();
    const messages = [
      ...(request.system ? [{ role: 'system', content: request.system }] : []),
      { role: 'user', content: request.user },
    ];
    const json = (await postJson(
      `${this.opts.baseUrl}/v1/chat/completions`,
      { authorization: `Bearer ${this.opts.apiKey}` },
      {
        model: this.model,
        max_tokens: request.maxTokens ?? 1024,
        temperature: request.temperature ?? 0,
        messages,
      },
      { provider: this.name, timeoutMs: this.opts.timeoutMs, fetchImpl: this.opts.fetchImpl },
    )) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = json.choices?.[0]?.message?.content ?? '';
    return {
      text,
      usage: {
        inputTokens: json.usage?.prompt_tokens ?? request.user.length,
        outputTokens: json.usage?.completion_tokens ?? text.length,
      },
      latencyMs: Date.now() - started,
    };
  }
}

/**
 * OpenAI Chat Completions adapter (a configured fallback). Same port; the
 * gateway routes to it only when the primary throws (spec §26.2, §33.3).
 */
export class OpenAiModelProvider extends OpenAiCompatibleProvider {
  constructor(options: HttpProviderOptions) {
    super('openai', 'https://api.openai.com', options);
  }
}

/**
 * Groq adapter. Groq serves its models behind an OpenAI-compatible endpoint
 * (`https://api.groq.com/openai/v1/chat/completions`), so it reuses the shared
 * implementation verbatim — only the provider name (for cost attribution) and
 * the API base differ. Selected with `AI_DEFAULT_PROVIDER=groq` + `GROQ_API_KEY`.
 */
export class GroqModelProvider extends OpenAiCompatibleProvider {
  constructor(options: HttpProviderOptions) {
    super('groq', 'https://api.groq.com/openai', options);
  }
}
