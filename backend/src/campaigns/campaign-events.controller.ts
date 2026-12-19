import { setTimeout as wait } from 'node:timers/promises';
import {
  Controller,
  Get,
  HttpException,
  NotFoundException,
  Param,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { errorBody } from '../http/api-errors.js';
import {
  invalidRequest,
  resourceId,
  tenantResourceGuard,
} from '../http/tenant-resource.js';
import {
  AccessGuard,
  assertAccess,
  IdentityGuard,
  RequireAccess,
  requirePrincipal,
} from '../identity/identity.guards.js';
import type { PrincipalRequest } from '../identity/identity.guards.js';
import { IdentityService } from '../identity/identity.service.js';
import { CampaignStore } from './campaign.store.js';
import { campaignReadAccess } from './campaign.controller.js';
import { CampaignMonitor, snapshotIntervalMs } from './campaign-monitor.js';

@Controller('campaigns')
export class CampaignEventsController {
  constructor(
    private readonly monitor: CampaignMonitor,
    private readonly identity: IdentityGuard,
    private readonly sessions: IdentityService,
  ) {}

  @Get(':id/events')
  @UseGuards(IdentityGuard, tenantResourceGuard(CampaignStore), AccessGuard)
  @RequireAccess(campaignReadAccess)
  async events(
    @Req() req: PrincipalRequest,
    @Res() res: Response,
    @Param('id') id: string,
  ) {
    if (Object.keys(req.query).length) throw invalidRequest();
    // CORS alone hides events from an untrusted browser but still lets it occupy a stream slot.
    const origin = req.get('origin');
    if (origin !== undefined) this.sessions.assertTrustedOrigin(origin);
    const principal = requirePrincipal(req);
    const stream = this.monitor.open(principal, resourceId(id));
    const disconnected = new AbortController();
    const signal = AbortSignal.any([stream.shutdown, disconnected.signal]);
    const close = () => {
      disconnected.abort();
      stream.close();
    };
    res.once('close', close);
    try {
      while (!signal.aborted && !res.destroyed) {
        const snapshot = await stream.snapshot();
        if (signal.aborted || res.destroyed) break;
        // Revalidate immediately before writing each frame, including on cache hits.
        const current = await this.identity.authenticate(req);
        if (!current.organisationId.equals(principal.organisationId))
          throw new NotFoundException();
        assertAccess(current, campaignReadAccess);
        if (signal.aborted || res.destroyed) break;
        let frame = '';
        if (!res.headersSent) {
          res.set({
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'private, no-store, no-transform',
            'X-Accel-Buffering': 'no',
          });
          frame = 'retry: 3000\n\n';
        }
        // Every frame replaces the snapshot. Nothing is lost by reconnecting to a slow socket.
        frame += `event: progress\ndata: ${JSON.stringify({ data: snapshot })}\n\n`;
        if (!res.write(frame)) {
          res.destroy();
          break;
        }
        await wait(snapshotIntervalMs, undefined, { signal });
      }
    } catch (error) {
      if (signal.aborted || res.destroyed) return;
      if (!res.headersSent) throw error;
      const status = error instanceof HttpException ? error.getStatus() : 500;
      res.end(
        `event: stream-error\ndata: ${JSON.stringify(errorBody(error, status))}\n\n`,
      );
    } finally {
      res.off('close', close);
      close();
      // A shutdown during initial I/O must also release the HTTP connection.
      // Other pre-frame HTTP failures go to the normal exception filter.
      if (!res.writableEnded && !res.destroyed) {
        if (res.headersSent) res.end();
        else if (stream.shutdown.aborted)
          res.status(503).json(errorBody(undefined, 503));
      }
    }
  }
}
