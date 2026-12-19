import { Injectable, NotFoundException } from '@nestjs/common';
import { Schema, Types } from 'mongoose';
import { resourceId } from '../http/tenant-resource.js';
import { InfrastructureConnections } from '../infrastructure/connections.js';
import { tenantScope } from '../identity/identity.js';
import type { Principal } from '../identity/identity.js';

interface Template {
  organisationId: Types.ObjectId;
  name: string;
  body: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<Template>(
  {
    organisationId: { type: Schema.Types.ObjectId, required: true },
    name: { type: String, required: true },
    body: { type: String, required: true },
    version: { type: Number, default: 1 },
  },
  { timestamps: true },
);
schema.index({ organisationId: 1, updatedAt: -1, _id: -1 });

export function presentTemplate(template: Template & { _id: Types.ObjectId }) {
  const { name, body, version, createdAt, updatedAt } = template;
  return {
    id: template._id.toHexString(),
    name,
    body,
    version,
    createdAt,
    updatedAt,
  };
}

@Injectable()
export class TemplateStore {
  constructor(private readonly connections: InfrastructureConnections) {}

  private get model() {
    return this.connections.mongo.model('RelayTemplate', schema, 'templates');
  }

  private indexes?: Promise<unknown>;

  async create(principal: Principal, data: Pick<Template, 'name' | 'body'>) {
    this.indexes ??= this.model.createIndexes().catch((error: unknown) => {
      this.indexes = undefined;
      throw error;
    });
    await this.indexes;
    return this.model.create({ ...data, ...tenantScope(principal) });
  }

  async list(principal: Principal, limit: number, cursor?: string) {
    const anchor = cursor
      ? await this.require(principal, resourceId(cursor))
      : undefined;
    const rows = await this.model
      .find({
        ...tenantScope(principal),
        ...(anchor && {
          $or: [
            { updatedAt: { $lt: anchor.updatedAt } },
            { updatedAt: anchor.updatedAt, _id: { $lt: anchor._id } },
          ],
        }),
      })
      .sort({ updatedAt: -1, _id: -1 })
      .limit(limit + 1)
      .lean()
      .exec();
    const data = rows.slice(0, limit).map(presentTemplate);
    return {
      data,
      page: {
        nextCursor: rows.length > limit ? (data.at(-1)?.id ?? null) : null,
      },
    };
  }

  async require(principal: Principal, id: Types.ObjectId) {
    const template = await this.model
      .findOne({ ...tenantScope(principal), _id: id })
      .lean()
      .exec();
    if (!template) throw new NotFoundException();
    return template;
  }

  async update(
    principal: Principal,
    id: Types.ObjectId,
    patch: Partial<Pick<Template, 'name' | 'body'>>,
  ) {
    const template = await this.model
      .findOneAndUpdate(
        { ...tenantScope(principal), _id: id },
        { $set: patch, $inc: { version: 1 } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    if (!template) throw new NotFoundException();
    return template;
  }

  async delete(principal: Principal, id: Types.ObjectId) {
    const result = await this.model
      .deleteOne({ ...tenantScope(principal), _id: id })
      .exec();
    if (!result.deletedCount) throw new NotFoundException();
  }
}
