import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Schema, Types } from 'mongoose';
import type { ClientSession } from 'mongoose';
import { resourceId } from '../http/tenant-resource.js';
import { InfrastructureConnections } from '../infrastructure/connections.js';
import { tenantScope } from '../identity/identity.js';
import type { Principal } from '../identity/identity.js';
import type { ContactData } from './contact-data.js';

interface Contact extends ContactData {
  organisationId: Types.ObjectId;
  optedOutAt: Date | null;
  deletedAt: Date | null;
  admissionVersion: number;
}

const schema = new Schema<Contact>(
  {
    organisationId: { type: Schema.Types.ObjectId, required: true },
    name: { type: String, required: true },
    emailNormalized: { type: String, default: null },
    phoneE164: { type: String, default: null },
    tags: { type: [String], required: true },
    attributes: { type: Schema.Types.Mixed, default: () => ({}) },
    optedOutAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
    admissionVersion: { type: Number, default: 0 },
  },
  { minimize: false },
);

schema.index(
  { organisationId: 1, emailNormalized: 1 },
  {
    unique: true,
    partialFilterExpression: { emailNormalized: { $type: 'string' } },
  },
);
schema.index(
  { organisationId: 1, phoneE164: 1 },
  {
    unique: true,
    partialFilterExpression: { phoneE164: { $type: 'string' } },
  },
);
schema.index({ organisationId: 1, deletedAt: 1, _id: 1 });
schema.index({ organisationId: 1, deletedAt: 1, tags: 1, _id: 1 });

export function isDuplicateAddress(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 11000
  );
}

export function presentContact(contact: Contact & { _id: Types.ObjectId }) {
  return {
    id: contact._id.toHexString(),
    name: contact.name,
    email: contact.emailNormalized,
    phone: contact.phoneE164,
    tags: contact.tags,
    attributes: contact.attributes,
    optedOutAt: contact.optedOutAt,
  };
}

@Injectable()
export class ContactStore {
  constructor(private readonly connections: InfrastructureConnections) {}

  private get model() {
    return this.connections.mongo.model('RelayContact', schema, 'contacts');
  }

  campaignTargets(
    organisationId: Types.ObjectId,
    tags: string[],
    after: Types.ObjectId | null,
    limit: number,
    session: ClientSession,
  ) {
    return this.model
      .find({
        organisationId,
        deletedAt: null,
        tags: { $in: tags },
        ...(after && { _id: { $gt: after } }),
      })
      .sort({ _id: 1 })
      .limit(limit)
      .session(session)
      .lean()
      .exec();
  }

  private indexes?: Promise<unknown>;

  ensureIndexes() {
    this.indexes ??= this.model.createIndexes().catch((error: unknown) => {
      this.indexes = undefined;
      throw error;
    });
    return this.indexes;
  }

  private visible(principal: Principal) {
    return { ...tenantScope(principal), deletedAt: null };
  }

  async require(principal: Principal, id: Types.ObjectId) {
    const contact = await this.model
      .findOne({ ...this.visible(principal), _id: id })
      .lean()
      .exec();
    if (!contact) throw new NotFoundException();
    return contact;
  }

  async list(
    principal: Principal,
    limit: number,
    cursor?: string,
    tag?: string,
  ) {
    if (cursor) await this.require(principal, resourceId(cursor));
    const rows = await this.model
      .find({
        ...this.visible(principal),
        ...(cursor && { _id: { $gt: resourceId(cursor) } }),
        ...(tag && { tags: tag }),
      })
      .sort({ _id: 1 })
      .limit(limit + 1)
      .lean()
      .exec();
    const data = rows.slice(0, limit).map(presentContact);
    return {
      data,
      page: {
        nextCursor: rows.length > limit ? (data.at(-1)?.id ?? null) : null,
      },
    };
  }

  async create(principal: Principal, data: ContactData) {
    await this.ensureIndexes();
    try {
      return await this.model.create({ ...data, ...tenantScope(principal) });
    } catch (error) {
      this.addressError(error);
    }
  }

  /** A version condition prevents two patches from independently removing the last usable address. */
  async update(
    principal: Principal,
    id: Types.ObjectId,
    version: number,
    data: ContactData,
  ) {
    try {
      const contact = await this.model
        .findOneAndUpdate(
          { ...this.visible(principal), _id: id, admissionVersion: version },
          { $set: data, $inc: { admissionVersion: 1 } },
          { returnDocument: 'after' },
        )
        .lean()
        .exec();
      if (contact) return contact;
      await this.require(principal, id);
      throw new ConflictException({
        code: 'CONTACT_CHANGED',
        message: 'Contact changed; retry the update',
      });
    } catch (error) {
      this.addressError(error);
    }
  }

  private addressError(error: unknown): never {
    if (isDuplicateAddress(error)) {
      throw new ConflictException({
        code: 'DUPLICATE_ADDRESS',
        message: 'Address already exists in this organisation',
      });
    }
    throw error;
  }

  async optOut(principal: Principal, id: Types.ObjectId) {
    const contact = await this.model
      .findOneAndUpdate(
        { ...this.visible(principal), _id: id, optedOutAt: null },
        { $set: { optedOutAt: new Date() }, $inc: { admissionVersion: 1 } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return contact ?? this.require(principal, id);
  }

  /** Reserve deleted addresses so an import cannot silently recreate an opted-out contact. */
  async delete(principal: Principal, id: Types.ObjectId) {
    const now = new Date();
    const result = await this.model
      .updateOne(
        { ...this.visible(principal), _id: id },
        [
          {
            $set: {
              deletedAt: now,
              optedOutAt: { $ifNull: ['$optedOutAt', now] },
              admissionVersion: { $add: ['$admissionVersion', 1] },
            },
          },
        ],
        { updatePipeline: true },
      )
      .exec();
    if (!result.matchedCount) throw new NotFoundException();
  }

  /** Check both address types once per batch; indexes remain authoritative across concurrent writes. */
  async insertImportBatch(
    organisationId: Types.ObjectId,
    rows: readonly ContactData[],
    session: ClientSession,
  ) {
    if (!rows.length) return [];
    const existing = await this.model
      .find({
        organisationId,
        $or: [
          {
            emailNormalized: {
              $in: rows.flatMap((row) => row.emailNormalized ?? []),
            },
          },
          { phoneE164: { $in: rows.flatMap((row) => row.phoneE164 ?? []) } },
        ],
      })
      .select('emailNormalized phoneE164')
      .session(session)
      .lean()
      .exec();
    const emails = new Set(
      existing.flatMap((row) => row.emailNormalized ?? []),
    );
    const phones = new Set(existing.flatMap((row) => row.phoneE164 ?? []));
    const documents: (ContactData & { organisationId: Types.ObjectId })[] = [];
    const duplicates = rows.map((row) => {
      const { emailNormalized: email, phoneE164: phone } = row;
      if ((email && emails.has(email)) || (phone && phones.has(phone)))
        return true;
      if (email) emails.add(email);
      if (phone) phones.add(phone);
      documents.push({ ...row, organisationId });
      return false;
    });
    if (documents.length)
      await this.model.insertMany(documents, { session, ordered: true });
    return duplicates;
  }
}
