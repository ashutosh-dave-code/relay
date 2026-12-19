import { Module } from '@nestjs/common';
import { IdentityModule } from '../../identity/identity.module.js';
import { InfrastructureModule } from '../../infrastructure/infrastructure.module.js';
import { ContactModule } from '../contact.module.js';
import { ContactImportController } from './contact-import.controller.js';
import { ContactImportQueue } from './contact-import.queue.js';
import { ContactImportStore } from './contact-import.store.js';

@Module({
  imports: [ContactModule, IdentityModule, InfrastructureModule],
  controllers: [ContactImportController],
  providers: [ContactImportStore, ContactImportQueue],
  exports: [ContactImportStore, ContactImportQueue],
})
export class ContactImportModule {}
