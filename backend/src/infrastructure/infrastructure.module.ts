import { Module } from '@nestjs/common';
import { InfrastructureConnections } from './connections.js';
import { RuntimeConfig } from './runtime-config.js';

@Module({
  providers: [
    {
      provide: RuntimeConfig,
      useFactory: () => new RuntimeConfig(process.env),
    },
    InfrastructureConnections,
  ],
  exports: [InfrastructureConnections],
})
export class InfrastructureModule {}
