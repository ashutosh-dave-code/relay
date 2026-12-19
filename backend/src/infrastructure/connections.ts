import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { createConnection } from 'mongoose';
import { RuntimeConfig } from './runtime-config.js';

@Injectable()
export class InfrastructureConnections
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(InfrastructureConnections.name);
  readonly mongo;
  readonly redis;
  readonly deliveryQueue;

  constructor(config: RuntimeConfig) {
    this.mongo = createConnection();
    this.mongo.on('error', () => this.logger.warn('MongoDB connection error'));
    this.redis = new Redis(config.redisUrl, {
      connectTimeout: 3000,
      commandTimeout: 2000,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      lazyConnect: true,
    });
    this.redis.on('error', () => this.logger.warn('Redis connection error'));
    this.deliveryQueue = new Queue<unknown, unknown>('delivery', {
      connection: this.redis,
      prefix: config.queuePrefix,
    });
    this.deliveryQueue.on('error', () =>
      this.logger.warn('BullMQ queue error'),
    );
    this.mongoUri = config.mongoUri;
  }

  private readonly mongoUri: string;

  async onModuleInit() {
    try {
      // BullMQ opens the shared Redis connection on initialization.
      await Promise.all([
        this.mongo.openUri(this.mongoUri, {
          serverSelectionTimeoutMS: 3000,
          maxPoolSize: 10,
          autoIndex: false,
          autoCreate: false,
        }),
        this.deliveryQueue.waitUntilReady(),
      ]);
    } catch {
      await this.onModuleDestroy();
      throw new Error(
        'Could not initialize MongoDB and Redis/BullMQ connections',
      );
    }
  }

  async isReady(): Promise<boolean> {
    const db = this.mongo.db;
    if (!db || this.mongo.readyState !== 1 || this.redis.status !== 'ready') {
      return false;
    }
    try {
      const [primary, redis]: [unknown, string] = await Promise.all([
        db.admin().command({ hello: 1 }, { timeoutMS: 2000 }),
        this.redis.ping(),
      ]);
      return (
        typeof primary === 'object' &&
        primary !== null &&
        'isWritablePrimary' in primary &&
        primary.isWritablePrimary === true &&
        redis === 'PONG'
      );
    } catch {
      return false;
    }
  }

  async onModuleDestroy() {
    try {
      await this.deliveryQueue.close();
    } finally {
      this.redis.disconnect();
      await this.mongo.close();
    }
  }
}
