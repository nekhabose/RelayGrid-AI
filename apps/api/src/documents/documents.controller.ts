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
import { DOCUMENT_TYPES, INGESTION_CHANNELS } from '@relaygrid/domain';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const IngestBody = z.object({
  type: z.enum(DOCUMENT_TYPES),
  channel: z.enum(INGESTION_CHANNELS),
  filename: z.string().min(1),
  contentType: z.string().min(1),
  sizeBytes: z.number().positive(),
  checksum: z.string().min(1),
  loadId: z.string().optional(),
  shipmentId: z.string().optional(),
  carrierId: z.string().optional(),
  scanClean: z.boolean().optional(),
});

const ClassifyBody = z.object({
  type: z.enum(DOCUMENT_TYPES),
  confidence: z.number().min(0).max(1),
  extraction: z.record(z.unknown()).optional(),
});

const PodBody = z.object({
  channel: z.enum(INGESTION_CHANNELS),
  filename: z.string().min(1),
  contentType: z.string().min(1),
  sizeBytes: z.number().positive(),
  checksum: z.string().min(1),
  shipmentId: z.string().min(1),
  loadId: z.string().optional(),
  reference: z.string().optional(),
  confidence: z.number().min(0).max(1).optional(),
});

/**
 * Document management HTTP surface (plan Phase 2, spec §22). Ingest documents
 * (malware scan + checksum dedupe), apply schema-validated classification, capture
 * proof of delivery, and mint signed access URLs. All gated by `documents:manage`.
 */
@Controller('v1/documents')
@UseGuards(AuthGuard, RbacGuard)
export class DocumentsController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('documents:manage')
  async ingest(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(IngestBody, body);
    return this.app.documentService.ingest(req.ctx!, b);
  }

  @Post('proof-of-delivery')
  @HttpCode(201)
  @RequirePermission('documents:manage')
  async pod(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(PodBody, body);
    return this.app.documentService.recordProofOfDelivery(req.ctx!, b);
  }

  @Get()
  @RequirePermission('documents:manage')
  async list(@Req() req: AuthedRequest, @Query('loadId') loadId?: string, @Query('shipmentId') shipmentId?: string) {
    return this.app.documentService.list(req.ctx!, { loadId, shipmentId });
  }

  @Get(':id')
  @RequirePermission('documents:manage')
  async get(@Req() req: AuthedRequest, @Param('id') id: string) {
    const doc = await this.app.documentService.get(req.ctx!, id);
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }

  @Get(':id/url')
  @RequirePermission('documents:manage')
  async url(@Req() req: AuthedRequest, @Param('id') id: string) {
    return { url: await this.app.documentService.signedUrl(req.ctx!, id) };
  }

  @Post(':id/classification')
  @HttpCode(200)
  @RequirePermission('documents:manage')
  async classify(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(ClassifyBody, body);
    return this.app.documentService.classify(req.ctx!, id, b);
  }
}
