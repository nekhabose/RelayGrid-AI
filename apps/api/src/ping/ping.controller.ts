import { randomUUID } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ValidationError } from '@relaygrid/contracts';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';

const CreatePingBody = z.object({ message: z.string().min(1).max(500) });

/**
 * Reference endpoint exercising the full guarded flow over HTTP:
 * AuthGuard → RbacGuard → PingService (policy → domain → repo → event →
 * workflow → audit). The idempotency key is taken from the `Idempotency-Key`
 * header (spec §29.2), defaulting to a generated UUID when absent.
 */
@Controller('v1/ping')
@UseGuards(AuthGuard, RbacGuard)
export class PingController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('ping:create')
  async create(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<{ pingId: string; workflowId: string; replayed: boolean }> {
    const parsed = CreatePingBody.safeParse(body);
    if (!parsed.success) {
      throw new ValidationError('Invalid ping payload', parsed.error.flatten());
    }
    return this.app.pingService.create(req.ctx!, {
      message: parsed.data.message,
      idempotencyKey: idempotencyKey && idempotencyKey.length > 0 ? idempotencyKey : randomUUID(),
    });
  }

  @Get(':id')
  @RequirePermission('ping:read')
  async get(@Req() req: AuthedRequest, @Param('id') id: string) {
    const ping = await this.app.pingService.get(req.ctx!, id);
    if (!ping) throw new NotFoundException('Ping not found');
    return ping;
  }
}
