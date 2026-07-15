import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const channel = z.enum(['sms', 'whatsapp', 'telegram', 'in_app']);

const IngestBody = z.object({
  channel,
  contactAddress: z.string().min(1),
  body: z.string().default(''),
  carrierId: z.string().optional(),
  loadId: z.string().optional(),
});

const SendBody = z.object({
  channel,
  contactAddress: z.string().min(1),
  body: z.string().min(1),
  richLinks: z
    .array(z.object({ kind: z.enum(['tracking', 'rate_confirmation', 'document_upload']), url: z.string() }))
    .optional(),
  carrierId: z.string().optional(),
  loadId: z.string().optional(),
  hasConsent: z.boolean().optional(),
  confidence: z.number().min(0).max(1).optional(),
  localHour: z.number().int().min(0).max(23).optional(),
  config: z
    .object({
      mode: z.enum(['draft_only', 'human_approval', 'autonomous']).optional(),
      confidenceThreshold: z.number().optional(),
      quietHoursStart: z.number().optional(),
      quietHoursEnd: z.number().optional(),
      sendingLimitPerWindow: z.number().optional(),
    })
    .optional(),
});

const ApprovalBody = z.object({ send: z.boolean() });
const ReceiptBody = z.object({ status: z.enum(['queued', 'sent', 'delivered', 'read', 'failed']) });

/** SMS/WhatsApp messaging HTTP surface (plan Phase 3 Epic 3.2, spec §17). */
@Controller('v1/messages')
@UseGuards(AuthGuard, RbacGuard)
export class MessagingController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post('inbound')
  @HttpCode(201)
  @RequirePermission('messaging:manage')
  async ingest(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(IngestBody, body);
    return this.app.messagingService.ingest(req.ctx!, b);
  }

  @Post()
  @HttpCode(200)
  @RequirePermission('messaging:manage')
  async send(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(SendBody, body);
    return this.app.messagingService.send(req.ctx!, b);
  }

  @Post(':id/approval')
  @HttpCode(200)
  @RequirePermission('messaging:manage')
  async approve(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(ApprovalBody, body);
    return this.app.messagingService.approve(req.ctx!, id, b.send);
  }

  @Post(':id/delivery-receipt')
  @HttpCode(200)
  @RequirePermission('messaging:manage')
  async receipt(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(ReceiptBody, body);
    return this.app.messagingService.recordDeliveryReceipt(req.ctx!, id, b.status);
  }

  @Get()
  @RequirePermission('messaging:manage')
  async list(@Req() req: AuthedRequest) {
    return this.app.messagingService.list(req.ctx!);
  }

  @Get(':id')
  @RequirePermission('messaging:manage')
  async get(@Req() req: AuthedRequest, @Param('id') id: string) {
    const message = await this.app.messagingService.get(req.ctx!, id);
    if (!message) throw new NotFoundException('Message not found');
    return message;
  }
}
