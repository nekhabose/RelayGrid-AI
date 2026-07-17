import { describe, it, expect } from 'vitest';
import { ModelGateway, MockModelProvider, defaultPromptRegistry } from '@relaygrid/ai-gateway';
import { AVAILABILITY_CALL_PROMPT_ID } from '@relaygrid/domain';
import {
  AvailabilityCallAnalyst,
  AvailabilityCallDialogue,
  type LoadContext,
} from '@relaygrid/app-core';
import { LiveCallController } from './live-call-controller';

const LOAD: LoadContext = {
  brokerName: 'RelayGrid',
  equipmentLabel: 'dry van',
  originCity: 'Dallas',
  originState: 'TX',
  destinationCity: 'Phoenix',
  destinationState: 'AZ',
  pickupWhen: 'tomorrow morning',
};

function analyst(json: string): AvailabilityCallAnalyst {
  const gateway = new ModelGateway({
    primary: new MockModelProvider({ [AVAILABILITY_CALL_PROMPT_ID]: json }),
    registry: defaultPromptRegistry(),
  });
  return new AvailabilityCallAnalyst(gateway, 'tenant-1');
}

function controller(json: string) {
  const spoken: string[] = [];
  const synthesized: string[] = [];
  const ctrl = new LiveCallController(new AvailabilityCallDialogue(LOAD), analyst(json), {
    synthesize: async (line) => {
      synthesized.push(line);
      return Buffer.from(line); // stand-in for TTS audio
    },
    sendAudio: (audio) => {
      spoken.push(audio.toString());
    },
  });
  return { ctrl, spoken, synthesized };
}

describe('LiveCallController', () => {
  it('speaks the opening line on begin and advances as utterances arrive', async () => {
    const { ctrl, spoken } = controller(
      JSON.stringify({
        outcome: 'interested',
        truckAvailable: true,
        equipmentType: 'dry_van',
        pickupAvailability: '2026-07-20T08:00:00-05:00',
        isCorrectDispatcher: true,
        followUpContact: null,
        confidence: 0.9,
      }),
    );
    await ctrl.begin();
    expect(spoken[0]).toContain('Hi, this is RelayGrid');

    for (const reply of ['yes dispatch', 'sure', 'we do', 'yes', 'none', 'text']) {
      await ctrl.onCallerUtterance(reply);
    }
    expect(ctrl.isComplete).toBe(true);
    expect(ctrl.transcript).toContain('Carrier: we do');

    const { extraction, signal } = await ctrl.finish();
    expect(extraction.outcome).toBe('interested');
    expect(signal.viable).toBe(true);
    expect(ctrl.isSettled).toBe(true);
  });

  it('ignores empty utterances and stops advancing after the call completes', async () => {
    const { ctrl, synthesized } = controller(
      JSON.stringify({
        outcome: 'not_interested',
        truckAvailable: null,
        equipmentType: null,
        pickupAvailability: null,
        isCorrectDispatcher: true,
        followUpContact: null,
        confidence: 0.8,
      }),
    );
    await ctrl.begin();
    await ctrl.onCallerUtterance('   '); // whitespace ignored
    await ctrl.onCallerUtterance('not interested'); // triggers early close
    expect(ctrl.isComplete).toBe(true);
    const linesAfterClose = synthesized.length;
    await ctrl.onCallerUtterance('anything else'); // ignored after done
    expect(synthesized.length).toBe(linesAfterClose);
  });
});
