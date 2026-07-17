import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AnthropicModelProvider, GroqModelProvider, OpenAiModelProvider } from './http-provider';
import { createModelGateway, defaultPromptRegistry } from './factory';
import { ModelGateway } from './gateway';
import { PromptRegistry } from './prompt-registry';
import { costOf } from './pricing';

/**
 * G2.1 proof: the real model providers speak their vendors' HTTP wire format and
 * the gateway routes/fails-over across them. Each vendor is a local fake HTTP
 * server, so this runs with no API keys — exactly how CI exercises the adapter.
 */

interface Captured {
  path: string;
  auth: string | undefined;
  body: unknown;
}

function fakeServer(handler: (req: Captured) => { status: number; json: unknown }): Promise<{
  server: Server;
  url: string;
  calls: Captured[];
}> {
  const calls: Captured[] = [];
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const captured: Captured = {
          path: req.url ?? '',
          auth: (req.headers['authorization'] as string) ?? (req.headers['x-api-key'] as string),
          body: raw ? JSON.parse(raw) : null,
        };
        calls.push(captured);
        const { status, json } = handler(captured);
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(json));
      });
    });
    server.listen(0, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, url: `http://127.0.0.1:${port}`, calls });
    });
  });
}

describe('AnthropicModelProvider (real Messages API wire format)', () => {
  let fake: Awaited<ReturnType<typeof fakeServer>>;
  beforeAll(async () => {
    fake = await fakeServer((req) => {
      expect(req.path).toBe('/v1/messages');
      return {
        status: 200,
        json: {
          content: [{ type: 'text', text: 'ranked #1 for freshness' }],
          usage: { input_tokens: 12, output_tokens: 5 },
        },
      };
    });
  });
  afterAll(() => fake.server.close());

  it('maps prompt → Messages payload and reads usage back', async () => {
    const provider = new AnthropicModelProvider({ apiKey: 'sk-test', model: 'claude-opus-4-8', baseUrl: fake.url });
    const result = await provider.complete({ promptId: 'x', tenantId: 't', system: 'S', user: 'U' });
    expect(result.text).toBe('ranked #1 for freshness');
    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 5 });
    const sent = fake.calls.at(-1)!;
    expect(sent.auth).toBe('sk-test');
    expect((sent.body as { messages: { content: string }[] }).messages[0].content).toBe('U');
    expect((sent.body as { system: string }).system).toBe('S');
  });
});

describe('GroqModelProvider (OpenAI-compatible wire format)', () => {
  it('POSTs the chat-completions shape with a bearer token and reads usage back', async () => {
    const fake = await fakeServer((req) => {
      expect(req.path).toBe('/v1/chat/completions');
      return {
        status: 200,
        json: {
          choices: [{ message: { content: 'ranked #1 — freshest capacity' } }],
          usage: { prompt_tokens: 9, completion_tokens: 4 },
        },
      };
    });
    const provider = new GroqModelProvider({ apiKey: 'gsk-test', model: 'llama-3.3-70b-versatile', baseUrl: fake.url });
    expect(provider.name).toBe('groq');
    const result = await provider.complete({ promptId: 'x', tenantId: 't', system: 'S', user: 'U' });
    expect(result.text).toBe('ranked #1 — freshest capacity');
    expect(result.usage).toEqual({ inputTokens: 9, outputTokens: 4 });
    const sent = fake.calls.at(-1)!;
    expect(sent.auth).toBe('Bearer gsk-test');
    const body = sent.body as { model: string; messages: { role: string; content: string }[] };
    expect(body.model).toBe('llama-3.3-70b-versatile');
    expect(body.messages).toEqual([
      { role: 'system', content: 'S' },
      { role: 'user', content: 'U' },
    ]);
    // Cost accounting resolves a real per-token price for the Groq model.
    expect(costOf('llama-3.3-70b-versatile', result.usage)).toBeGreaterThan(0);
    fake.server.close();
  });

  it('is selectable as the primary via the factory, with OpenAI/Anthropic as fallbacks', async () => {
    const groq = await fakeServer(() => ({ status: 500, json: { error: 'boom' } }));
    const openai = await fakeServer(() => ({
      status: 200,
      json: { choices: [{ message: { content: 'from openai fallback' } }], usage: { prompt_tokens: 2, completion_tokens: 2 } },
    }));
    const gateway = createModelGateway({
      defaultProvider: 'groq',
      groqApiKey: 'gsk',
      groqBaseUrl: groq.url,
      openaiApiKey: 'osk',
      openaiBaseUrl: openai.url,
    });
    const result = await gateway.complete({ promptId: 'match.explain', tenantId: 't', user: 'why?' });
    expect(result.provider).toBe('openai'); // groq failed → fell over to the configured fallback
    expect(result.text).toBe('from openai fallback');
    groq.server.close();
    openai.server.close();
  });
});

describe('gateway fallback across real adapters', () => {
  it('falls over from a failing Anthropic to OpenAI', async () => {
    const anthropic = await fakeServer(() => ({ status: 529, json: { error: 'overloaded' } }));
    const openai = await fakeServer(() => ({
      status: 200,
      json: {
        choices: [{ message: { content: 'fallback answer' } }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      },
    }));
    const registry = new PromptRegistry();
    registry.register({
      promptId: 'p', version: 1, owner: 'o', purpose: 'x', model: 'm', temperature: 0,
      toolSet: [], evaluationScore: 1, deployedAt: '2026-07-15T00:00:00Z', rollbackVersion: null,
    });
    const gateway = new ModelGateway({
      primary: new AnthropicModelProvider({ apiKey: 'k', model: 'claude-opus-4-8', baseUrl: anthropic.url }),
      fallbacks: [new OpenAiModelProvider({ apiKey: 'k2', model: 'gpt-4o', baseUrl: openai.url })],
      registry,
    });
    const result = await gateway.complete({ promptId: 'p', tenantId: 't', user: 'hi' });
    expect(result.text).toBe('fallback answer');
    expect(result.provider).toBe('openai');
    anthropic.server.close();
    openai.server.close();
  });
});

describe('createModelGateway factory', () => {
  it('defaults to the hermetic mock provider with no keys', async () => {
    const gateway = createModelGateway({ defaultProvider: 'mock' });
    expect(gateway).toBeInstanceOf(ModelGateway);
    const registry = defaultPromptRegistry();
    expect(registry.has('match.explain')).toBe(true);
    expect(registry.has('voice.call.extract')).toBe(true);
  });

  it('wires anthropic primary + openai fallback when both keys are present', () => {
    const gateway = createModelGateway({
      defaultProvider: 'anthropic',
      anthropicApiKey: 'a',
      openaiApiKey: 'b',
    });
    expect(gateway).toBeInstanceOf(ModelGateway);
  });
});
