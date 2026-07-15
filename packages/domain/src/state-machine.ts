import { InvalidTransitionError } from '@relaygrid/contracts';

/**
 * Minimal, reusable finite-state-machine helper. Domain lifecycles (loads,
 * negotiations, shipments, bookings) are modelled as explicit transition maps so
 * illegal transitions fail deterministically rather than being silently allowed
 * by an LLM (plan: deterministic control of high-risk actions).
 */
export class StateMachine<S extends string> {
  constructor(private readonly transitions: Readonly<Record<S, readonly S[]>>) {}

  canTransition(from: S, to: S): boolean {
    return this.transitions[from]?.includes(to) ?? false;
  }

  /** Returns `to` if the transition is legal; otherwise throws. */
  assertTransition(from: S, to: S): S {
    if (!this.canTransition(from, to)) {
      throw new InvalidTransitionError(from, to);
    }
    return to;
  }

  nextStates(from: S): readonly S[] {
    return this.transitions[from] ?? [];
  }
}
