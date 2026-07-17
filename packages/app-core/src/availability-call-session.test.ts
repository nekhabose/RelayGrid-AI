import { describe, it, expect } from 'vitest';
import { ModelGateway, MockModelProvider, defaultPromptRegistry } from '@relaygrid/ai-gateway';
import { AVAILABILITY_CALL_PROMPT_ID } from '@relaygrid/domain';
import { AvailabilityCallAnalyst } from './availability-call-analyst';
import { AvailabilityCallDialogue, type LoadContext } from './availability-call-dialogue';
import { AvailabilityCallSession, TranscriptSpeaker } from './availability-call-session';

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

describe('AvailabilityCallSession — the simulate-first harness', () => {
  it('runs a full call, builds a transcript, speaks every line, and extracts the outcome', async () => {
    const speaker = new TranscriptSpeaker();
    const session = new AvailabilityCallSession(
      new AvailabilityCallDialogue(LOAD),
      analyst(
        JSON.stringify({
          outcome: 'interested',
          truckAvailable: true,
          equipmentType: 'dry_van',
          pickupAvailability: '2026-07-20T08:00:00-05:00',
          isCorrectDispatcher: true,
          followUpChannel: 'sms',
          followUpContact: null,
          confidence: 0.9,
        }),
      ),
      speaker,
    );

    const { transcript, analysis, repliesConsumed } = await session.run([
      'yes this is dispatch',
      'sounds good',
      'we have a van',
      'yes we can make it',
      'no constraints',
      'text works',
    ]);

    // Every agent line was spoken and every turn is in the transcript.
    expect(speaker.spokenLines.length).toBeGreaterThanOrEqual(7);
    expect(transcript).toContain('Agent: Hi, this is RelayGrid');
    expect(transcript).toContain('Carrier: we have a van');
    expect(repliesConsumed).toBe(6);

    // The schema-validated outcome flows out of the same code path production uses.
    expect(analysis.extraction.outcome).toBe('interested');
    expect(analysis.signal.viable).toBe(true);
    expect(analysis.signal.pickupAvailability).toBe('2026-07-20T08:00:00-05:00');
  });

  it('ends the call early on a hard no and yields a non-viable signal', async () => {
    const session = new AvailabilityCallSession(
      new AvailabilityCallDialogue(LOAD),
      analyst(
        JSON.stringify({
          outcome: 'not_interested',
          truckAvailable: null,
          equipmentType: null,
          pickupAvailability: null,
          isCorrectDispatcher: true,
          followUpContact: null,
          confidence: 0.8,
        }),
      ),
      new TranscriptSpeaker(),
    );
    const { analysis, repliesConsumed } = await session.run(['not interested, thanks']);
    expect(repliesConsumed).toBe(1);
    expect(analysis.signal.viable).toBe(false);
  });
});
