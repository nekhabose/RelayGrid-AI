import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { ModelGateway } from './gateway';
import { MockModelProvider } from './mock-provider';
import { PromptRegistry } from './prompt-registry';
import type { CompletionRequest, CompletionResult, ModelProvider } from './types';

function registry(): PromptRegistry {
  const r = new PromptRegistry();
  r.register({
    promptId: 'intent.classify',
    version: 1,
    owner: 'core',
    purpose: 'test',
    model: 'mock-1',
    temperature: 0,
    toolSet: [],
    evaluationScore: 1,
    deployedAt: '2026-01-01T00:00:00.000Z',
    rollbackVersion: null,
  });
  return r;
}

const base = { promptId: 'intent.classify', tenantId: 't1' };

describe('model gateway', () => {
  it('validates structured output against a schema', async () => {
    const schema = z.object({ intent: z.enum(['book', 'reject']), confidence: z.number() });
    const gateway = new ModelGateway({
      primary: new MockModelProvider({
        'intent.classify': JSON.stringify({ intent: 'book', confidence: 0.9 }),
      }),
      registry: registry(),
    });

    const { data } = await gateway.structured({ ...base, user: 'hi', schema });
    expect(data.intent).toBe('book');
    expect(data.confidence).toBeCloseTo(0.9);
  });

  it('rejects output that does not satisfy the schema', async () => {
    const schema = z.object({ intent: z.enum(['book', 'reject']) });
    const gateway = new ModelGateway({
      primary: new MockModelProvider({ 'intent.classify': JSON.stringify({ intent: 'nonsense' }) }),
      registry: registry(),
    });
    await expect(gateway.structured({ ...base, user: 'hi', schema })).rejects.toThrow(
      /schema validation/,
    );
  });

  it('falls back to the next provider when the primary throws', async () => {
    const failing: ModelProvider = {
      name: 'primary',
      model: 'x',
      async complete(): Promise<Omit<CompletionResult, 'provider' | 'model'>> {
        throw new Error('provider down');
      },
    };
    const gateway = new ModelGateway({
      primary: failing,
      fallbacks: [new MockModelProvider({ 'intent.classify': 'ok' })],
      registry: registry(),
    });
    const result = await gateway.complete({ ...base, user: 'hi' } as CompletionRequest);
    expect(result.provider).toBe('mock');
    expect(result.text).toBe('ok');
  });

  it('redacts PII from the prompt before dispatch', async () => {
    let seen = '';
    const capture: ModelProvider = {
      name: 'capture',
      model: 'x',
      async complete(req): Promise<Omit<CompletionResult, 'provider' | 'model'>> {
        seen = req.user;
        return { text: 'ok', usage: { inputTokens: 1, outputTokens: 1 }, latencyMs: 1 };
      },
    };
    const gateway = new ModelGateway({ primary: capture, registry: registry() });
    await gateway.complete({ ...base, user: 'call me at 415-555-1234 or a@b.com' });
    expect(seen).toContain('[PHONE]');
    expect(seen).toContain('[EMAIL]');
  });
});
