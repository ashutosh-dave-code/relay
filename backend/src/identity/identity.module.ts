import { Module } from '@nestjs/common';
import { InfrastructureModule } from '../infrastructure/infrastructure.module.js';
import {
  ApiKeysController,
  IdentityController,
} from './identity.controller.js';
import {
  AccessGuard,
  IdentityGuard,
  TenantApiKeyGuard,
} from './identity.guards.js';
import { IdentityService } from './identity.service.js';
import { IdentityStore } from './identity.store.js';

@Module({
  imports: [InfrastructureModule],
  controllers: [IdentityController, ApiKeysController],
  providers: [
    IdentityStore,
    IdentityService,
    IdentityGuard,
    AccessGuard,
    TenantApiKeyGuard,
  ],
  exports: [IdentityStore, IdentityService, IdentityGuard, AccessGuard],
})
export class IdentityModule {}
