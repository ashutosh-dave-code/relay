import { Module } from '@nestjs/common';
import { ContactModule } from '../contacts/contact.module.js';
import { InfrastructureModule } from '../infrastructure/infrastructure.module.js';
import { TemplateModule } from '../templates/template.module.js';
import { CampaignModels } from './campaign.models.js';
import { CampaignStore } from './campaign.store.js';
import { DeliveryStore } from './delivery.store.js';
import { DeliveryTelemetry } from './delivery-telemetry.js';
import { DispatchCoordinator } from './dispatch-coordinator.js';

@Module({
  imports: [InfrastructureModule, ContactModule, TemplateModule],
  providers: [
    CampaignModels,
    CampaignStore,
    DeliveryStore,
    DeliveryTelemetry,
    DispatchCoordinator,
  ],
  exports: [
    CampaignModels,
    CampaignStore,
    DeliveryStore,
    DeliveryTelemetry,
    DispatchCoordinator,
  ],
})
export class CampaignPersistenceModule {}
