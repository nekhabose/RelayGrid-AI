import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from './app.tokens';
import { AuthGuard } from './common/auth.guard';
import { RbacGuard } from './common/rbac.guard';
import { DomainExceptionFilter } from './common/domain-exception.filter';
import { HealthController } from './health/health.controller';
import { PingController } from './ping/ping.controller';
import { LoadsController } from './loads/loads.controller';
import { CarriersController } from './carriers/carriers.controller';
import { AvailabilityController } from './availability/availability.controller';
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

@Module({})
export class AppModule {
  /** Bind the composed Application into the DI container. */
  static forRoot(app: Application): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        PingController,
        LoadsController,
        CarriersController,
        AvailabilityController,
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
        DashboardController,
      ],
      providers: [
        { provide: APP_TOKEN, useValue: app },
        AuthGuard,
        RbacGuard,
        { provide: APP_FILTER, useClass: DomainExceptionFilter },
      ],
    };
  }
}
