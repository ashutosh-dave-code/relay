import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import {
  CampaignController,
  OrganisationDeliveryController,
} from './campaign.controller.js';
import { CampaignPersistenceModule } from './campaign-persistence.module.js';
import { CampaignEventsController } from './campaign-events.controller.js';
import { CampaignMonitor } from './campaign-monitor.js';
import { OperatorMetricsStore } from './operator-metrics.store.js';

@Module({
  imports: [IdentityModule, CampaignPersistenceModule],
  controllers: [
    CampaignController,
    CampaignEventsController,
    OrganisationDeliveryController,
  ],
  providers: [CampaignMonitor, OperatorMetricsStore],
})
export class CampaignModule {}
