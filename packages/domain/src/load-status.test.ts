import { describe, it, expect } from 'vitest';
import { InvalidTransitionError } from '@relaygrid/contracts';
import { loadStateMachine } from './load-status';

describe('load state machine', () => {
  it('allows the happy-path coverage sequence', () => {
    const path = [
      'draft',
      'validating',
      'open',
      'matching',
      'sourcing',
      'negotiating',
      'reserved',
      'booked',
      'dispatched',
      'in_transit',
      'delivered',
      'closed',
    ] as const;
    for (let i = 0; i < path.length - 1; i += 1) {
      expect(loadStateMachine.canTransition(path[i]!, path[i + 1]!)).toBe(true);
    }
  });

  it('rejects skipping straight from open to booked', () => {
    expect(loadStateMachine.canTransition('open', 'booked')).toBe(false);
    expect(() => loadStateMachine.assertTransition('open', 'booked')).toThrow(
      InvalidTransitionError,
    );
  });

  it('treats closed and cancelled as terminal', () => {
    expect(loadStateMachine.nextStates('closed')).toHaveLength(0);
    expect(loadStateMachine.nextStates('cancelled')).toHaveLength(0);
  });
});
