import { Body, Controller, Get, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { KMS_PROVIDERS } from '@relaygrid/domain';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const ConfigureBody = z.object({
  provider: z.enum(KMS_PROVIDERS),
  kekRef: z.string().min(1),
  rotationIntervalDays: z.number().int().positive().optional(),
});
const EncryptBody = z.object({ plaintext: z.string().min(1) });
const DecryptBody = z.object({ ciphertext: z.string().min(1), keyVersion: z.number().int().positive() });

/**
 * Customer-managed key surface (plan Phase 5, spec §32.1). Configure a BYOK key
 * ring, rotate it (old versions retained), read status, and envelope
 * encrypt/decrypt through the customer's KMS. Gated by `keys:manage`.
 */
@Controller('v1/enterprise/keys')
@UseGuards(AuthGuard, RbacGuard)
export class KeysController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post()
  @HttpCode(200)
  @RequirePermission('keys:manage')
  async configure(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.keyManagementService.configureKeyRing(req.ctx!, parse(ConfigureBody, body));
  }

  @Get()
  @RequirePermission('keys:manage')
  async status(@Req() req: AuthedRequest) {
    return this.app.keyManagementService.status(req.ctx!);
  }

  @Post('rotation')
  @HttpCode(200)
  @RequirePermission('keys:manage')
  async rotate(@Req() req: AuthedRequest) {
    return this.app.keyManagementService.rotate(req.ctx!);
  }

  @Post('encryption')
  @HttpCode(200)
  @RequirePermission('keys:manage')
  async encrypt(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(EncryptBody, body);
    return this.app.keyManagementService.encrypt(req.ctx!, b.plaintext);
  }

  @Post('decryption')
  @HttpCode(200)
  @RequirePermission('keys:manage')
  async decrypt(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.keyManagementService.decrypt(req.ctx!, parse(DecryptBody, body));
  }
}
