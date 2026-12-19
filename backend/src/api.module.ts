import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { CampaignModule } from './campaigns/campaign.module.js';
import { ContactModule } from './contacts/contact.module.js';
import { ContactImportModule } from './contacts/imports/contact-import.module.js';
import { ApiExceptionFilter } from './http/api-errors.js';
import { HealthController } from './http/health.controller.js';
import { IdentityModule } from './identity/identity.module.js';
import { InfrastructureModule } from './infrastructure/infrastructure.module.js';
import { MockProviderModule } from './mock-provider/mock-provider.module.js';
import { TemplateModule } from './templates/template.module.js';

@Module({
  imports: [
    AppModule,
    InfrastructureModule,
    IdentityModule,
    ContactModule,
    ContactImportModule,
    TemplateModule,
    MockProviderModule,
    CampaignModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_FILTER, useClass: ApiExceptionFilter }],
})
export class ApiModule {}
