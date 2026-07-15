import type { EventBus, EventEnvelope, Logger } from '@relaygrid/contracts';

/**
 * In-process event bus used as the Phase 0 default and in tests. It preserves
 * the same publish/subscribe contract as the production SQS-backed bus so
 * feature code is identical regardless of backend. Handler failures are logged
 * and isolated (one bad subscriber never blocks the publisher), mirroring the
 * at-least-once + dead-letter behaviour of the real bus.
 */
export class InMemoryEventBus implements EventBus {
  private readonly handlers = new Map<string, Array<(e: EventEnvelope) => Promise<void> | void>>();
  private readonly published: EventEnvelope[] = [];

  constructor(private readonly logger?: Logger) {}

  subscribe(type: string, handler: (e: EventEnvelope) => Promise<void> | void): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler);
    this.handlers.set(type, list);
  }

  async publish(event: EventEnvelope): Promise<void> {
    this.published.push(event);
    const handlers = this.handlers.get(event.type) ?? [];
    for (const handler of handlers) {
      try {
        await handler(event);
      } catch (err) {
        this.logger?.error('event handler failed', {
          eventType: event.type,
          eventId: event.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  /** Test/introspection helpers. */
  all(): readonly EventEnvelope[] {
    return this.published;
  }

  ofType(type: string): EventEnvelope[] {
    return this.published.filter((e) => e.type === type);
  }
}
