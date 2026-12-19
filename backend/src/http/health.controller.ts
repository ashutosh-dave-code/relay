import {
  Controller,
  Get,
  ServiceUnavailableException,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { InfrastructureConnections } from '../infrastructure/connections.js';

@Controller({ version: VERSION_NEUTRAL })
export class HealthController {
  constructor(private readonly connections: InfrastructureConnections) {}

  /** Keep liveness independent of upstream services; restarting the API won't repair an outage. */
  @Get('health')
  live() {
    return { status: 'ok' };
  }

  /** Signal when the API can accept traffic without exposing dependency errors. */
  @Get('ready')
  async ready() {
    if (!(await this.connections.isReady()))
      throw new ServiceUnavailableException();
    return { status: 'ready' };
  }
}
