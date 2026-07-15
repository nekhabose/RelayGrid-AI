import type { AuditRecord, AuditSink, Clock, IdGenerator, Logger } from '@relaygrid/contracts';

/**
 * Default AuditSink that emits every record to the structured log stream and
 * retains an in-memory copy (useful for tests and the reference flow). A
 * production sink would additionally append to the immutable `audit_log` table.
 */
export class LoggingAuditSink implements AuditSink {
  private readonly records: AuditRecord[] = [];

  constructor(private readonly logger: Logger) {}

  async record(entry: AuditRecord): Promise<void> {
    this.records.push(entry);
    this.logger.info('audit', { audit: entry });
  }

  /** Test/introspection helper. */
  all(): readonly AuditRecord[] {
    return this.records;
  }
}

/** Build a well-formed audit record from a partial + ambient id/clock. */
export function buildAuditRecord(
  ids: IdGenerator,
  clock: Clock,
  input: Omit<AuditRecord, 'id' | 'occurredAt' | 'metadata'> & {
    metadata?: Record<string, unknown>;
  },
): AuditRecord {
  return {
    id: ids.uuid(),
    occurredAt: clock.now().toISOString(),
    metadata: input.metadata ?? {},
    ...input,
  };
}
