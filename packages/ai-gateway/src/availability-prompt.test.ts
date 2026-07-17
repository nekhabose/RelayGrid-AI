import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { ModelGateway } from './gateway';
import { MockModelProvider } from './mock-provider';
import { defaultPromptRegistry } from './factory';

const PROMPT_ID = 'voice.call.availability';

describe('availability-call prompt registration (§37.4)', () => {
  it('ships registered in the default registry so structured() will accept it', () => {
    const registry = defaultPromptRegistry();
    expect(registry.has(PROMPT_ID)).toBe(true);
    expect(registry.resolve(PROMPT_ID).owner).toBe('voice');
  });

  it('round-trips a scripted extraction through the gateway structured() path', async () => {
    const extraction = {
      outcome: 'interested',
      truckAvailable: true,
      equipmentType: 'dry_van',
      pickupAvailability: '2026-07-20T08:00:00-05:00',
      confidence: 0.92,
    };
    const gateway = new ModelGateway({
      primary: new MockModelProvider({ [PROMPT_ID]: JSON.stringify(extraction) }),
      registry: defaultPromptRegistry(),
    });
    const schema = z.object({
      outcome: z.string(),
      truckAvailable: z.boolean().nullable(),
      equipmentType: z.string().nullable(),
      pickupAvailability: z.string().nullable(),
      confidence: z.number(),
    });
    const { data } = await gateway.structured({
      promptId: PROMPT_ID,
      tenantId: 'tenant-1',
      user: 'transcript…',
      schema,
    });
    expect(data.outcome).toBe('interested');
    expect(data.truckAvailable).toBe(true);
  });

  it('rejects an unregistered prompt id before any model call (§37.4 gate)', async () => {
    const gateway = new ModelGateway({
      primary: new MockModelProvider(),
      registry: defaultPromptRegistry(),
    });
    await expect(
      gateway.complete({ promptId: 'voice.call.unregistered', tenantId: 't', user: 'x' }),
    ).rejects.toThrow(/Unknown promptId/);
  });
});
