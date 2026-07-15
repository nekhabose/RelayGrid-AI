import { Body, Controller, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const RawEdiBody = z.object({ edi: z.string().min(1) });

const ResponseBody = z.object({
  senderId: z.string().min(1),
  receiverId: z.string().min(1),
  scac: z.string().min(1),
  shipmentId: z.string().min(1),
  accept: z.boolean(),
  controlNumber: z.string().min(1),
});

/**
 * EDI (ANSI X12) ingestion surface (plan Phase 5, spec §25). Accepts a raw
 * interchange in the `edi` field: 204 tenders become loads, 214 status messages
 * become tracking events, and 990 responses are generated. Gated by
 * `edi:process` (held by the integration service account and admins).
 */
@Controller('v1/edi')
@UseGuards(AuthGuard, RbacGuard)
export class EdiController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post('tenders')
  @HttpCode(200)
  @RequirePermission('edi:process')
  async ingestTender(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(RawEdiBody, body);
    return this.app.ediService.ingestTender(req.ctx!, b.edi);
  }

  @Post('statuses')
  @HttpCode(200)
  @RequirePermission('edi:process')
  async ingestStatus(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(RawEdiBody, body);
    return this.app.ediService.ingestStatus(req.ctx!, b.edi);
  }

  @Post('responses')
  @HttpCode(200)
  @RequirePermission('edi:process')
  async buildResponse(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.ediService.buildResponse(req.ctx!, parse(ResponseBody, body));
  }
}
