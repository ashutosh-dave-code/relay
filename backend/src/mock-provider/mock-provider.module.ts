import { Module } from '@nestjs/common';
import { CampaignPersistenceModule } from '../campaigns/campaign-persistence.module.js';
import { InfrastructureModule } from '../infrastructure/infrastructure.module.js';
import {
  InternalProviderGuard,
  MockProviderController,
} from './mock-provider.controller.js';
import { MockProviderService } from './mock-provider.service.js';
import { MockProviderStore } from './mock-provider.store.js';
import { ProviderIngress } from './provider-ingress.js';
import { ProviderOutcomeSource } from './provider-outcome.js';

@Module({
  imports: [InfrastructureModule, CampaignPersistenceModule],
  controllers: [MockProviderController],
  providers: [
    InternalProviderGuard,
    MockProviderStore,
    ProviderIngress,
    ProviderOutcomeSource,
    MockProviderService,
  ],
  exports: [MockProviderStore],
})
export class MockProviderModule {}
