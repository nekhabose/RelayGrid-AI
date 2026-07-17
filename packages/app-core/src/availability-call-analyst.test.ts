import { describe, it, expect } from 'vitest';
import { ModelGateway } from '@relaygrid/ai-gateway';
import { MockModelProvider } from '@relaygrid/ai-gateway';
import { defaultPromptRegistry } from '@relaygrid/ai-gateway';
import { AVAILABILITY_CALL_PROMPT_ID } from '@relaygrid/domain';
import { AvailabilityCallAnalyst } from './availability-call-analyst';

function gatewayReturning(json: string): ModelGateway {
  return new ModelGateway({
    primary: new MockModelProvider({ [AVAILABILITY_CALL_PROMPT_ID]: json }),
    registry: defaultPromptRegistry(),
  });
}

describe('AvailabilityCallAnalyst', () => {
  it('validates a real extraction against the domain schema and derives a viable signal', async () => {
    const gateway = gatewayReturning(
      JSON.stringify({
        outcome: 'interested',
        truckAvailable: true,
        equipmentType: 'dry_van',
        pickupAvailability: '2026-07-20T08:00:00-05:00',
        deliveryConstraints: 'deliver by Wed',
        isCorrectDispatcher: true,
        followUpChannel: 'sms',
        followUpContact: '+14695551212',
        confidence: 0.93,
      }),
    );
    const analyst = new AvailabilityCallAnalyst(gateway, 'tenant-1');
    const { extraction, signal } = await analyst.analyze('Agent: …\nCarrier: yes we have a van');
    expect(extraction.outcome).toBe('interested');
    expect(extraction.followUpChannel).toBe('sms');
    expect(signal.viable).toBe(true);
    expect(signal.equipmentType).toBe('dry_van');
  });

  it('degrades a malformed model output to a safe no-answer, never an invented fact', async () => {
    const analyst = new AvailabilityCallAnalyst(gatewayReturning('not json at all'), 'tenant-1');
    const { extraction, signal } = await analyst.analyze('garbled');
    expect(extraction.outcome).toBe('no_answer');
    expect(extraction.confidence).toBe(0);
    expect(signal.viable).toBe(false);
  });

  it('does not pass through capacity when the carrier declined', async () => {
    const gateway = gatewayReturning(
      JSON.stringify({
        outcome: 'no_truck',
        truckAvailable: false,
        equipmentType: 'dry_van',
        pickupAvailability: null,
        isCorrectDispatcher: true,
        followUpContact: null,
        confidence: 0.8,
      }),
    );
    const { signal } = await new AvailabilityCallAnalyst(gateway, 'tenant-1').analyze('no trucks today');
    expect(signal.viable).toBe(false);
    expect(signal.equipmentType).toBeNull();
  });
});
