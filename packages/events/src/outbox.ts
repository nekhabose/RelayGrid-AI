import type { EventBus, EventEnvelope, Logger } from '@relaygrid/contracts';

/**
 * Transactional outbox (spec §28.4, §30). In production, domain writes and the
 * event row are committed in the same DB transaction; a relay then publishes
 * pending rows to the real bus and marks them sent, guaranteeing no event is
 * lost if the process crashes between commit and publish.
 *
 * This in-memory implementation models the same two-step (stage → relay) shape
 * so application code is written against it unchanged.
 */
export interface OutboxRecord {
  event: EventEnvelope;
  status: 'pending' | 'sent';
}

export class InMemoryOutbox {
  private readonly records: OutboxRecord[] = [];

  constructor(
    private readonly bus: EventBus,
    private readonly logger?: Logger,
  ) {}

  /** Stage an event for publication (would join the domain DB transaction). */
  stage(event: EventEnvelope): void {
    this.records.push({ event, status: 'pending' });
  }

  /** Publish all pending events and mark them sent. */
  async relay(): Promise<number> {
    let sent = 0;
    for (const record of this.records) {
      if (record.status !== 'pending') continue;
      await this.bus.publish(record.event);
      record.status = 'sent';
      sent += 1;
    }
    if (sent > 0) this.logger?.debug('outbox relayed', { count: sent });
    return sent;
  }

  pending(): OutboxRecord[] {
    return this.records.filter((r) => r.status === 'pending');
  }
}
