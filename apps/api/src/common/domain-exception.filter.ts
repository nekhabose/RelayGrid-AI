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

    if (exception instanceof UnauthorizedError) {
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

    if (exception instanceof DomainError) {
      code = exception.code;
      message = exception.message;
    }

    res.status(status).json({
      error: { code, message },
      correlationId: req.correlationId ?? null,
    });
  }
}
