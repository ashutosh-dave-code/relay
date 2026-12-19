import { Injectable, Logger, Module } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Worker } from 'bullmq';
import type { Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { resourceId } from '../../http/tenant-resource.js';
import { InfrastructureConnections } from '../../infrastructure/connections.js';
import { InfrastructureModule } from '../../infrastructure/infrastructure.module.js';
import {
  CsvFileError,
  importBatchSize,
  parseContactCsv,
} from './contact-csv.js';
import { ContactImportModule } from './contact-import.module.js';
import { ContactImportQueue, importQueueName } from './contact-import.queue.js';
import type { ImportJob } from './contact-import.queue.js';
import { ContactImportStore } from './contact-import.store.js';

@Injectable()
class ContactImportWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ContactImportWorker.name);
  private connection?: Redis;
  private worker?: Worker<ImportJob, void>;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private recovery?: Promise<void>;

  constructor(
    private readonly connections: InfrastructureConnections,
    private readonly store: ContactImportStore,
    private readonly queue: ContactImportQueue,
  ) {}

  async onApplicationBootstrap() {
    await this.store.ensureIndexes();
    // Blocking BullMQ connections must wait through transient Redis failures.
    this.connection = this.connections.redis.duplicate({
      maxRetriesPerRequest: null,
      enableOfflineQueue: true,
      commandTimeout: undefined,
    });
    this.connection.on('error', () =>
      this.logger.warn('Import worker Redis unavailable'),
    );
    this.worker = new Worker<ImportJob, void>(
      importQueueName,
      (job) => this.process(job),
      {
        connection: this.connection,
        prefix: this.connections.deliveryQueue.opts.prefix,
        concurrency: 1,
        maxStalledCount: 3,
      },
    );
    this.worker.on('error', () =>
      this.logger.warn('Import worker unavailable'),
    );
    await this.worker.waitUntilReady();
    this.scheduleRecovery(0);
  }

  private scheduleRecovery(delay: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.recovery = this.recover()
        .catch(() => this.logger.warn('Contact import recovery will retry'))
        .finally(() => this.scheduleRecovery(10_000));
    }, delay).unref();
  }

  private async recover() {
    for (const item of await this.store.recoverable()) {
      const id = item._id.toHexString();
      const job = await this.queue.instance.getJob(id);
      if (!job) await this.queue.publish(id);
      else if ((await job.getState()) === 'failed') {
        await this.store.fail(
          item._id,
          'IMPORT_FAILED',
          'Import could not be completed after retries',
        );
      }
    }
  }

  private async process(job: Job<ImportJob, void>): Promise<void> {
    const id = resourceId(job.data.importId);
    const item = await this.store.load(id);
    if (
      item?.csv === undefined ||
      item.status === 'failed' ||
      item.status === 'completed'
    )
      return;
    let rows;
    try {
      rows = parseContactCsv(item.csv);
    } catch (error) {
      if (!(error instanceof CsvFileError)) throw error;
      await this.store.fail(id, error.code, error.message);
      return;
    }
    await this.store.start(id, rows.length);
    for (;;) {
      const checkpoint = await this.store.progress(id);
      if (checkpoint?.status !== 'running') return;
      if (checkpoint.processed >= rows.length) break;
      const offset = checkpoint.processed;
      await this.store.applyBatch(
        id,
        item.organisationId,
        offset,
        rows.slice(offset, offset + importBatchSize),
      );
    }
    await this.store.complete(id, rows.length);
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    try {
      await this.recovery;
      await this.worker?.close();
    } finally {
      this.connection?.disconnect();
    }
  }
}

@Module({
  imports: [InfrastructureModule, ContactImportModule],
  providers: [ContactImportWorker],
})
export class ContactImportWorkerModule {}
