import { Injectable } from '@nestjs/common';
import { InfrastructureConnections } from '../infrastructure/connections.js';
import { campaignSchema, messageSchema } from './campaign-models.js';

@Injectable()
export class CampaignModels {
  private indexes?: Promise<unknown>;

  constructor(readonly infrastructure: InfrastructureConnections) {}

  get campaigns() {
    return this.infrastructure.mongo.model(
      'RelayCampaign',
      campaignSchema,
      'campaigns',
    );
  }

  get messages() {
    return this.infrastructure.mongo.model(
      'RelayDeliveryMessage',
      messageSchema,
      'messages',
    );
  }

  ensureIndexes() {
    this.indexes ??= Promise.all([
      this.campaigns.createIndexes(),
      this.messages.createIndexes(),
    ]).catch((error: unknown) => {
      this.indexes = undefined;
      throw error;
    });
    return this.indexes;
  }

  get db() {
    const db = this.infrastructure.mongo.db;
    if (!db) throw new Error('MongoDB unavailable');
    return db;
  }
}
