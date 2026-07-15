import {
  Catch,
  type ArgumentsHost,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  DomainError,
  ForbiddenError,
  TenantIsolationError,
  UnauthorizedError,
  ValidationError,
  InvalidTransitionError,
} from '@relaygrid/contracts';
import type { AuthedRequest } from './request-context';

/** Map a domain error `code` to an HTTP status (spec §29.2). */
function statusForCode(code: string): HttpStatus {
  switch (code) {
    case 'unauthorized':
      return HttpStatus.UNAUTHORIZED;
    case 'forbidden':
    case 'tenant_isolation':
      return HttpStatus.FORBIDDEN;
    case 'not_found':
      return HttpStatus.NOT_FOUND;
    case 'validation_error':
    case 'invalid_transition':
      return HttpStatus.BAD_REQUEST;
    case 'conflict':
    case 'double_booking':
    case 'reservation_conflict':
    case 'stale_availability':
      return HttpStatus.CONFLICT;
    default:
      return HttpStatus.INTERNAL_SERVER_ERROR;
  }
}

/** Maps typed domain errors to a consistent HTTP error envelope (spec §29.2). */
@Catch()
export class DomainExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<AuthedRequest>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'internal_error';
    let message = 'Internal server error';

    if (exception instanceof DomainError) {
      // Map by stable error code so domain-package errors (double_booking,
      // stale_availability, ...) get correct statuses without importing each.
      status = statusForCode(exception.code);
      code = exception.code;
      message = exception.message;
    } else if (exception instanceof UnauthorizedError) {
      status = HttpStatus.UNAUTHORIZED;
    } else if (exception instanceof ForbiddenError || exception instanceof TenantIsolationError) {
      status = HttpStatus.FORBIDDEN;
    } else if (
      exception instanceof ValidationError ||
      exception instanceof InvalidTransitionError
    ) {
      status = HttpStatus.BAD_REQUEST;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      message = exception.message;
    }

    res.status(status).json({
      error: { code, message },
      correlationId: req.correlationId ?? null,
    });
  }
}
