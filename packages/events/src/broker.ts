import type { Broker, EventEnvelope, Logger } from '@relaygrid/contracts';

/**
 * In-memory {@link Broker} — the dev/test default and the single-node transport.
 * It records every published event and every dead-letter so tests can assert
 * exactly-once relay and at-least-once delivery. In a multi-service deployment
 * this is swapped for {@link SqsBroker} at the composition root; the outbox +
 * relay pipeline in front of it is identical either way, so the durability
 * guarantee (spec §30) does not depend on which broker is wired.
 *
 * Optional in-process subscribers let a single-node deployment fan an event out
 * to downstream handlers without a separate consumer process — the same
 * ergonomics as {@link InMemoryEventBus}, but reached only after the event has
 * been durably staged and relayed.
 */
export class InMemoryBroker implements Broker {
  private readonly delivered: EventEnvelope[] = [];
  private readonly dead: Array<{ event: EventEnvelope; reason: string }> = [];
  private readonly consumers: Array<(e: EventEnvelope) => Promise<void> | void> = [];
  /** Force the next N publishes to fail, to exercise the relay's retry/DLQ path. */
  private failuresRemaining = 0;

  constructor(private readonly logger?: Logger) {}

  /** Register a cross-process-style consumer (invoked after a successful relay). */
  consume(handler: (e: EventEnvelope) => Promise<void> | void): void {
    this.consumers.push(handler);
  }

  /** Test hook: make the next `count` publish() calls throw (transient outage). */
  failNext(count: number): void {
    this.failuresRemaining = count;
  }

  async publish(event: EventEnvelope): Promise<void> {
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1;
      throw new Error('broker unavailable (injected)');
    }
    this.delivered.push(event);
    for (const consumer of this.consumers) {
      await consumer(event);
    }
  }

  async deadLetter(event: EventEnvelope, reason: string): Promise<void> {
    this.dead.push({ event, reason });
    this.logger?.error('event dead-lettered', { eventId: event.id, type: event.type, reason });
  }

  /** Introspection helpers for tests. */
  all(): readonly EventEnvelope[] {
    return this.delivered;
  }

  ofType(type: string): EventEnvelope[] {
    return this.delivered.filter((e) => e.type === type);
  }

  deadLetters(): ReadonlyArray<{ event: EventEnvelope; reason: string }> {
    return this.dead;
  }
}
