import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { InfrastructureModule } from '../infrastructure/infrastructure.module.js';
import { ContactController } from './contact.controller.js';
import { ContactStore } from './contact.store.js';

@Module({
  imports: [InfrastructureModule, IdentityModule],
  controllers: [ContactController],
  providers: [ContactStore],
  exports: [ContactStore],
})
export class ContactModule {}
