import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { InfrastructureModule } from '../infrastructure/infrastructure.module.js';
import { TemplateController } from './template.controller.js';
import { TemplateStore } from './template.store.js';

@Module({
  imports: [InfrastructureModule, IdentityModule],
  controllers: [TemplateController],
  providers: [TemplateStore],
  exports: [TemplateStore],
})
export class TemplateModule {}
