import type { Broker, Logger } from '@relaygrid/contracts';
import type { PgOutbox, RelayOptions } from './pg-outbox';

export interface OutboxRelayOptions extends RelayOptions {
  /** Idle poll interval when a pass drains nothing. */
  pollIntervalMs?: number;
}

/**
 * Background relay process (spec §30) that drains the transactional outbox to the
 * broker. It loops: drain full batches back-to-back while rows remain, then sleep
 * `pollIntervalMs` when idle. Deployed as its own long-running worker (see
 * apps/workflow-worker), it is horizontally scalable — `relayBatch` locks rows
 * with `FOR UPDATE SKIP LOCKED`, so N relay replicas never double-deliver an
 * event. Delivery is at-least-once; consumers dedupe on `event.id`.
 */
export class OutboxRelay {
  private running = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly outbox: PgOutbox,
    private readonly broker: Broker,
    private readonly options: OutboxRelayOptions = {},
    private readonly logger?: Logger,
  ) {}

  /** Start the poll loop. Returns immediately; the loop runs until stop(). */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.logger?.info('outbox relay started', {
      pollIntervalMs: this.options.pollIntervalMs ?? 1_000,
    });
    void this.loop();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * Drain until the outbox has no immediately-available rows, returning the total
   * relayed. Exposed so tests and a run-once deploy hook can drive the relay
   * deterministically without the poll loop.
   */
  async drain(): Promise<{ sent: number; deadLettered: number }> {
    let sent = 0;
    let deadLettered = 0;
    for (;;) {
      const pass = await this.outbox.relayBatch(this.broker, this.options);
      sent += pass.sent;
      deadLettered += pass.deadLettered;
      if (pass.sent + pass.failed + pass.deadLettered === 0) break;
    }
    return { sent, deadLettered };
  }

  private async loop(): Promise<void> {
    const idleMs = this.options.pollIntervalMs ?? 1_000;
    while (this.running) {
      try {
        await this.drain();
      } catch (err) {
        this.logger?.error('outbox relay pass failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      if (!this.running) break;
      await new Promise<void>((resolve) => {
        this.timer = setTimeout(resolve, idleMs);
      });
    }
  }
}
