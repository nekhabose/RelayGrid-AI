import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN, AUTH_VERIFIER, HEALTH_AGGREGATOR } from './app.tokens';
import type { HealthAggregator } from './health/health-aggregator';
import type { ApiConfig } from './config';
import { AuthGuard } from './common/auth.guard';
import { RbacGuard } from './common/rbac.guard';
import { createTokenVerifier } from './common/request-context';
import { DomainExceptionFilter } from './common/domain-exception.filter';
import { HealthController } from './health/health.controller';
import { MetricsController } from './observability/metrics.controller';
import { MetricsInterceptor } from './observability/metrics.interceptor';
import { PingController } from './ping/ping.controller';
import { LoadsController } from './loads/loads.controller';
import { CarriersController } from './carriers/carriers.controller';
import { AvailabilityController } from './availability/availability.controller';
import { VoiceController } from './voice/voice.controller';
import { BookingsController } from './bookings/bookings.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { BrokerConfigController } from './broker-config/broker-config.controller';
import { ReviewsController } from './reviews/reviews.controller';
import { IntegrationsController } from './integrations/integrations.controller';
import { TrackingController } from './tracking/tracking.controller';
import { DocumentsController } from './documents/documents.controller';
import { EmailController } from './email/email.controller';
import { DriversController } from './drivers/drivers.controller';
import { CarrierPreferencesController } from './carrier-preferences/carrier-preferences.controller';
import { MessagingController } from './messaging/messaging.controller';
import { OffersController } from './offers/offers.controller';
import { AppointmentsController } from './appointments/appointments.controller';
import { FraudController } from './fraud/fraud.controller';
import { RelationshipsController } from './relationships/relationships.controller';
import { MarketplaceController } from './marketplace/marketplace.controller';
import { RecoveryController } from './recovery/recovery.controller';
import { EnterpriseIdentityController } from './enterprise/enterprise-identity.controller';
import { ScimController } from './scim/scim.controller';
import { EdiController } from './edi/edi.controller';
import { AuditReportController } from './enterprise/audit-report.controller';
import { KeysController } from './enterprise/keys.controller';
import { SlaController } from './enterprise/sla.controller';
import { AiTelemetryController } from './enterprise/ai-telemetry.controller';
import { ComplianceController } from './enterprise/compliance.controller';
import { LaunchController } from './enterprise/launch.controller';

@Module({})
export class AppModule {
  /** Bind the composed Application + configured auth into the DI container. */
  static forRoot(app: Application, config: ApiConfig, health: HealthAggregator): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        MetricsController,
        PingController,
        LoadsController,
        CarriersController,
        AvailabilityController,
        VoiceController,
        BookingsController,
        BrokerConfigController,
        ReviewsController,
        IntegrationsController,
        TrackingController,
        DocumentsController,
        EmailController,
        DriversController,
        CarrierPreferencesController,
        MessagingController,
        OffersController,
        AppointmentsController,
        FraudController,
        RelationshipsController,
        MarketplaceController,
        RecoveryController,
        EnterpriseIdentityController,
        ScimController,
        EdiController,
        AuditReportController,
        KeysController,
        SlaController,
        AiTelemetryController,
        ComplianceController,
        LaunchController,
        DashboardController,
      ],
      providers: [
        { provide: APP_TOKEN, useValue: app },
        { provide: AUTH_VERIFIER, useValue: createTokenVerifier(config.auth) },
        { provide: HEALTH_AGGREGATOR, useValue: health },
        AuthGuard,
        RbacGuard,
        // Global guards: every route is authenticated (AuthGuard) and RBAC-checked
        // (RbacGuard) unless it opts out with @Public(). Registration order matters
        // — AuthGuard runs first so RbacGuard sees req.ctx (Workstream G0.2).
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: RbacGuard },
        { provide: APP_FILTER, useClass: DomainExceptionFilter },
        // Phase G4: RED metrics for every request when metrics are enabled.
        ...(config.observability.metricsEnabled
          ? [{ provide: APP_INTERCEPTOR, useClass: MetricsInterceptor }]
          : []),
      ],
    };
  }
}
