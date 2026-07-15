import { NotFoundError, type MutableRepository, type RequestContext } from '@relaygrid/contracts';
import type { Driver } from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface RetentionServiceDeps extends ServiceDeps {
  drivers: MutableRepository<Driver>;
  /** Retention window in days (from config); reported by policy(). */
  dataRetentionDays: number;
}

export interface ErasureInput {
  subjectType: 'driver';
  subjectId: string;
  reason?: string;
}

export interface ErasureResult {
  subjectType: string;
  subjectId: string;
  erasedFields: string[];
  erasedAt: string;
}

const ERASED = '[erased]';

/**
 * Data-retention & right-to-erasure (Phase G4 — compliance program; spec §32
 * data protection). Implements the GDPR/CCPA erasure right as a real operation:
 * given a subject, PII fields are irreversibly redacted in place (optimistic-
 * locked update), and the erasure itself is written to the immutable audit log —
 * so the record of *what was erased and by whom* survives even though the PII
 * does not. `compliance:erase`-gated. Non-PII operational fields (ids, HOS,
 * status) are preserved so downstream references and analytics remain valid.
 *
 * The retention *policy* (window in days) is surfaced by `policy()`; a scheduled
 * sweep that erases subjects past the window reuses `eraseSubject`.
 */
export class RetentionService {
  constructor(private readonly deps: RetentionServiceDeps) {}

  policy(ctx: RequestContext): { dataRetentionDays: number } {
    authorize(ctx, 'compliance:erase', ctx.tenantId);
    return { dataRetentionDays: this.deps.dataRetentionDays };
  }

  async eraseSubject(ctx: RequestContext, input: ErasureInput): Promise<ErasureResult> {
    return withSpan('RetentionService.eraseSubject', async () => {
      authorize(ctx, 'compliance:erase', ctx.tenantId);
      if (input.subjectType !== 'driver') {
        throw new NotFoundError(`unsupported erasure subject type: ${input.subjectType}`);
      }
      const driver = await this.deps.drivers.findById(ctx, input.subjectId);
      if (!driver) throw new NotFoundError('driver not found');

      const erasedFields = ['name', 'phone', 'email', 'currentLocation'];
      const redacted: Driver = {
        ...driver,
        name: ERASED,
        phone: ERASED,
        email: null,
        currentLocation: null,
        // Consent is void once PII is erased — no basis to track.
        trackingConsent: false,
      };
      await this.deps.drivers.update(ctx, redacted, driver.version);

      const erasedAt = this.deps.clock.now().toISOString();
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'data.subject_erased',
          aggregateId: input.subjectId,
          aggregateType: 'driver',
          payload: { subjectType: input.subjectType, fields: erasedFields.length },
        }),
      );
      // The erasure is itself auditable — the immutable record of the action
      // outlives the PII it removed (spec §8.6 + §32).
      await audit(this.deps, ctx, {
        action: 'data.erasure',
        resourceType: 'driver',
        resourceId: input.subjectId,
        outcome: 'success',
        reason: input.reason ?? 'right-to-erasure request',
        metadata: { erasedFields },
      });

      return { subjectType: input.subjectType, subjectId: input.subjectId, erasedFields, erasedAt };
    });
  }
}
