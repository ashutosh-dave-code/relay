import { rm, writeFile } from 'node:fs/promises';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { DeliveryWorkerModule } from './campaigns/delivery.worker.js';
import { ContactImportWorkerModule } from './contacts/imports/contact-import.worker.js';
import { InfrastructureConnections } from './infrastructure/connections.js';
import {
  workerHeartbeatIntervalMs,
  workerHeartbeatPath,
} from './infrastructure/worker-heartbeat.js';

@Module({ imports: [ContactImportWorkerModule, DeliveryWorkerModule] })
class WorkerModule {}

await rm(workerHeartbeatPath, { force: true });
const app = await NestFactory.createApplicationContext(WorkerModule);
app.enableShutdownHooks();
const connections = app.get(InfrastructureConnections);
const logger = new Logger('Worker');

async function heartbeat(): Promise<void> {
  try {
    if (await connections.isReady()) {
      await writeFile(workerHeartbeatPath, String(process.pid), {
        mode: 0o600,
      });
    }
  } catch {
    logger.warn('Could not update worker readiness');
  } finally {
    setTimeout(() => void heartbeat(), workerHeartbeatIntervalMs).unref();
  }
}

await heartbeat();
logger.log('Worker infrastructure started without an HTTP listener');
