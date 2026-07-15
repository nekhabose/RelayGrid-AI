import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { EMAIL_AUTOMATION_MODES, EMAIL_CLASSIFICATIONS } from '@relaygrid/domain';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const IngestBody = z.object({
  mailbox: z.string().min(1),
  from: z.string().min(1),
  to: z.array(z.string().min(1)).min(1),
  subject: z.string().default(''),
  bodyPreview: z.string().optional(),
  loadId: z.string().optional(),
  carrierId: z.string().optional(),
  threadId: z.string().optional(),
});

const ClassifyBody = z.object({
  classification: z.enum(EMAIL_CLASSIFICATIONS),
  confidence: z.number().min(0).max(1),
  extraction: z.record(z.unknown()).optional(),
});

const ProcessBody = z.object({
  draftBody: z.string().min(1),
  config: z
    .object({
      mode: z.enum(EMAIL_AUTOMATION_MODES).optional(),
      confidenceThreshold: z.number().min(0).max(1).optional(),
      restrictedRecipientDomains: z.array(z.string()).optional(),
      sendingLimitPerWindow: z.number().int().positive().optional(),
    })
    .optional(),
});

const ApproveBody = z.object({ send: z.boolean() });

/**
 * Email agent HTTP surface (plan Phase 2, spec §16). Ingest and thread inbound
 * mail, classify it, run the automation decision (§16.4), and let an operator
 * approve or reject held drafts. All gated by `email:manage`.
 */
@Controller('v1/emails')
@UseGuards(AuthGuard, RbacGuard)
export class EmailController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('email:manage')
  async ingest(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(IngestBody, body);
    return this.app.emailService.ingest(req.ctx!, b);
  }

  @Get()
  @RequirePermission('email:manage')
  async list(@Req() req: AuthedRequest, @Query('threadId') threadId?: string) {
    return threadId
      ? this.app.emailService.listByThread(req.ctx!, threadId)
      : this.app.emailService.list(req.ctx!);
  }

  @Get('awaiting-approval')
  @RequirePermission('email:manage')
  async awaiting(@Req() req: AuthedRequest) {
    return this.app.emailService.listAwaitingApproval(req.ctx!);
  }

  @Get(':id')
  @RequirePermission('email:manage')
  async get(@Req() req: AuthedRequest, @Param('id') id: string) {
    const email = await this.app.emailService.get(req.ctx!, id);
    if (!email) throw new NotFoundException('Email not found');
    return email;
  }

  @Post(':id/classification')
  @HttpCode(200)
  @RequirePermission('email:manage')
  async classify(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(ClassifyBody, body);
    return this.app.emailService.classify(req.ctx!, id, b);
  }

  @Post(':id/process')
  @HttpCode(200)
  @RequirePermission('email:manage')
  async process(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(ProcessBody, body);
    return this.app.emailService.process(req.ctx!, id, b);
  }

  @Post(':id/approval')
  @HttpCode(200)
  @RequirePermission('email:manage')
  async approve(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(ApproveBody, body);
    return this.app.emailService.approve(req.ctx!, id, b.send);
  }
}
