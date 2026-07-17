import { describe, it, expect } from 'vitest';
import {
  AvailabilityCallDialogue,
  DIALOGUE_STEPS,
  looksLikeEarlyExit,
  type LoadContext,
} from './availability-call-dialogue';

const LOAD: LoadContext = {
  brokerName: 'RelayGrid',
  equipmentLabel: 'dry van',
  originCity: 'Dallas',
  originState: 'TX',
  destinationCity: 'Phoenix',
  destinationState: 'AZ',
  pickupWhen: 'tomorrow morning',
};

async function walk(dialogue: AvailabilityCallDialogue, replies: string[]) {
  const steps: string[] = [];
  let turn = await dialogue.open();
  steps.push(turn.step);
  let i = 0;
  while (!turn.done) {
    turn = await dialogue.next(replies[i++] ?? '');
    steps.push(turn.step);
  }
  return { steps, last: turn };
}

describe('AvailabilityCallDialogue', () => {
  it('grounds the opening line only in the load facts (no invented details)', async () => {
    const turn = await new AvailabilityCallDialogue(LOAD).open();
    expect(turn.step).toBe('greet_confirm_dispatcher');
    expect(turn.agentLine).toContain('RelayGrid');
    expect(turn.agentLine).toContain('dry van');
    expect(turn.agentLine).toContain('Dallas');
    expect(turn.agentLine).toContain('Phoenix');
  });

  it('walks all seven steps to close on a cooperative call', async () => {
    const { steps, last } = await walk(
      new AvailabilityCallDialogue(LOAD),
      ['yes this is dispatch', 'sure', 'we do', 'yes', 'none', 'text is fine'],
    );
    expect(steps).toEqual([...DIALOGUE_STEPS]);
    expect(last.done).toBe(true);
    expect(last.earlyExit).toBe(false);
  });

  it('exits early and politely when the carrier bows out', async () => {
    const { steps, last } = await walk(new AvailabilityCallDialogue(LOAD), ['not interested']);
    expect(last.step).toBe('close');
    expect(last.done).toBe(true);
    expect(last.earlyExit).toBe(true);
    // It did not walk the remaining questions.
    expect(steps).not.toContain('ask_pickup');
  });

  it('uses the model phraser when present but survives a phraser failure', async () => {
    const phrased = await new AvailabilityCallDialogue(LOAD, () => 'REPHRASED').open();
    expect(phrased.agentLine).toBe('REPHRASED');

    const fallback = await new AvailabilityCallDialogue(LOAD, () => {
      throw new Error('model down');
    }).open();
    expect(fallback.agentLine).toContain('RelayGrid'); // fell back to the template
  });

  it('detects common opt-out / hard-no phrases', () => {
    expect(looksLikeEarlyExit('please take me off your list')).toBe(true);
    expect(looksLikeEarlyExit('stop calling me')).toBe(true);
    expect(looksLikeEarlyExit('yeah we can do that')).toBe(false);
  });
});
