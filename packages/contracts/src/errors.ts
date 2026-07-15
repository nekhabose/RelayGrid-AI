/** Typed domain errors so the HTTP layer can map them to status codes. */

export class DomainError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** Authorization denial (missing permission or cross-tenant access). */
export class ForbiddenError extends DomainError {
  constructor(message = 'Forbidden') {
    super(message, 'forbidden');
  }
}

/** Authentication missing or invalid. */
export class UnauthorizedError extends DomainError {
  constructor(message = 'Unauthorized') {
    super(message, 'unauthorized');
  }
}

/** Input failed schema/business validation. */
export class ValidationError extends DomainError {
  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message, 'validation_error');
  }
}

/** An illegal state-machine transition was attempted. */
export class InvalidTransitionError extends DomainError {
  constructor(from: string, to: string) {
    super(`Illegal transition from "${from}" to "${to}"`, 'invalid_transition');
  }
}

/** A cross-tenant read/write was attempted — a hard isolation violation. */
export class TenantIsolationError extends DomainError {
  constructor(message = 'Cross-tenant access denied') {
    super(message, 'tenant_isolation');
  }
}

/** A resource was not found within the caller's tenant. */
export class NotFoundError extends DomainError {
  constructor(message = 'Not found') {
    super(message, 'not_found');
  }
}

/**
 * An optimistic-lock or resource conflict (spec §18.4). Mapped to HTTP 409 so a
 * concurrent update/booking loser gets a clear, retryable signal.
 */
export class ConflictError extends DomainError {
  constructor(message = 'Conflict') {
    super(message, 'conflict');
  }
}

/** Optimistic version mismatch on a concurrent update (spec §18.4). */
export class OptimisticLockError extends ConflictError {
  constructor(message = 'Version conflict; reload and retry') {
    super(message);
  }
}
