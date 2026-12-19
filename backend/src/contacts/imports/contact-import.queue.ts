import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { InfrastructureConnections } from '../../infrastructure/connections.js';

export const importQueueName = 'contact-import';
export interface ImportJob {
  importId: string;
}

@Injectable()
export class ContactImportQueue implements OnModuleDestroy {
  private readonly logger = new Logger(ContactImportQueue.name);
  private queue?: Queue<ImportJob, void>;

  constructor(private readonly connections: InfrastructureConnections) {}

  get instance() {
    if (!this.queue) {
      this.queue = new Queue<ImportJob, void>(importQueueName, {
        connection: this.connections.redis,
        prefix: this.connections.deliveryQueue.opts.prefix,
      });
      this.queue.on('error', () =>
        this.logger.warn('Contact import queue unavailable'),
      );
    }
    return this.queue;
  }

  publish(id: string) {
    return this.instance.add(
      'import',
      { importId: id },
      {
        jobId: id,
        attempts: 5,
        backoff: { type: 'exponential', delay: 500 },
        removeOnComplete: { age: 86400, count: 1000 },
        removeOnFail: { age: 86400, count: 1000 },
      },
    );
  }

  async onModuleDestroy() {
    await this.queue?.close();
  }
}
