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
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { idempotencyKey, parse } from '../http';

const CreateCarrierBody = z.object({
  legalName: z.string().min(1),
  mcNumber: z.string().min(1),
  dotNumber: z.string().optional(),
  equipmentTypes: z.array(z.string()).min(1),
  operatingStates: z.array(z.string()).default([]),
  fleetSize: z.number().int().positive().optional(),
  preferred: z.boolean().optional(),
  blocked: z.boolean().optional(),
});

const ImportBody = z.object({ csv: z.string().min(1) });

/** Carrier database HTTP surface (plan Epic 1.2): manual entry + CSV import. */
@Controller('v1/carriers')
@UseGuards(AuthGuard, RbacGuard)
export class CarriersController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('carriers:edit')
  async create(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    const b = parse(CreateCarrierBody, body);
    return this.app.carrierService.create(req.ctx!, { ...b, idempotencyKey: idempotencyKey(key) });
  }

  @Post('import')
  @HttpCode(200)
  @RequirePermission('carriers:edit')
  async import(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(ImportBody, body);
    return this.app.carrierService.importCsv(req.ctx!, b.csv);
  }

  @Get()
  @RequirePermission('carriers:read')
  async list(@Req() req: AuthedRequest) {
    return this.app.carrierService.list(req.ctx!);
  }

  @Get(':id')
  @RequirePermission('carriers:read')
  async get(@Req() req: AuthedRequest, @Param('id') id: string) {
    const carrier = await this.app.carrierService.get(req.ctx!, id);
    if (!carrier) throw new NotFoundException('Carrier not found');
    return carrier;
  }
}
