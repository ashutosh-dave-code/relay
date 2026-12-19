import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Schema, Types } from 'mongoose';
import { InfrastructureConnections } from '../infrastructure/connections.js';
import { planRates, roles, scopes, tenantScope } from './identity.js';
import type { Plan, Principal, Role, Scope } from './identity.js';

interface Organisation {
  slug: string;
  name: string;
  plan: Plan;
}

interface User {
  organisationId: Types.ObjectId;
  emailNormalized: string;
  registrationEmail?: string;
  passwordHash: string;
  role: Role;
  active: boolean;
}

interface ApiKey {
  organisationId: Types.ObjectId;
  publicKeyId: string;
  keyDigest: string;
  label: string;
  scopes: Scope[];
  createdBy: Types.ObjectId;
  createdAt: Date;
  revokedAt: Date | null;
}

const organisations = new Schema<Organisation>({
  slug: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  plan: { type: String, required: true, enum: Object.keys(planRates) },
});
const users = new Schema<User>({
  organisationId: { type: Schema.Types.ObjectId, required: true },
  emailNormalized: { type: String, required: true },
  registrationEmail: String,
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, required: true, enum: roles },
  active: { type: Boolean, required: true },
});
users.index({ organisationId: 1, emailNormalized: 1 }, { unique: true });
users.index({ emailNormalized: 1 });
users.index({ registrationEmail: 1 }, { unique: true, sparse: true });
const keys = new Schema<ApiKey>({
  organisationId: { type: Schema.Types.ObjectId, required: true },
  publicKeyId: { type: String, required: true, unique: true },
  keyDigest: { type: String, required: true, select: false },
  label: { type: String, required: true },
  scopes: { type: [String], required: true, enum: scopes },
  createdBy: { type: Schema.Types.ObjectId, required: true },
  createdAt: { type: Date, required: true },
  revokedAt: { type: Date, default: null },
});
keys.index({ organisationId: 1, createdAt: -1, _id: -1 });

function keyMetadata(
  key: Pick<ApiKey, 'label' | 'scopes' | 'createdAt' | 'revokedAt'> & {
    _id: Types.ObjectId;
  },
) {
  return {
    id: key._id.toHexString(),
    label: key.label,
    scopes: key.scopes,
    createdAt: key.createdAt,
    revokedAt: key.revokedAt,
  };
}

@Injectable()
export class IdentityStore {
  constructor(private readonly connections: InfrastructureConnections) {}

  private get organisations() {
    return this.connections.mongo.model(
      'RelayOrganisation',
      organisations,
      'organisations',
    );
  }

  private get users() {
    return this.connections.mongo.model('RelayUser', users, 'users');
  }

  private get keys() {
    return this.connections.mongo.model('RelayApiKey', keys, 'apiKeys');
  }

  private indexes?: Promise<void>;

  /** Wait for uniqueness constraints before accepting identity writes, retrying next call if setup fails. */
  ensureIndexes(): Promise<void> {
    this.indexes ??= Promise.all([
      this.organisations.createIndexes(),
      this.users.createIndexes(),
      this.keys.createIndexes(),
    ])
      .then(() => undefined)
      .catch((error: unknown) => {
        this.indexes = undefined;
        throw error;
      });
    return this.indexes;
  }

  organisationBySlug(slug: string) {
    return this.organisations.findOne({ slug }).read('primary').lean().exec();
  }

  organisationById(id: Types.ObjectId) {
    return this.organisations.findById(id).read('primary').lean().exec();
  }

  loginUser(organisationId: Types.ObjectId, emailNormalized: string) {
    return this.users
      .findOne({ organisationId, emailNormalized, active: true })
      .select('+passwordHash')
      .read('primary')
      .lean()
      .exec();
  }

  activeUser(userId: string) {
    return this.users
      .findOne({ _id: userId, active: true })
      .read('primary')
      .lean()
      .exec();
  }

  /** Commit the tenant and its first admin together. Unique indexes settle parallel sign-ups. */
  async register(input: Pick<Organisation, 'slug' | 'name'> & Pick<User, 'emailNormalized' | 'passwordHash'>) {
    await this.ensureIndexes();
    const { slug, name, emailNormalized, passwordHash } = input;
    const conflict = () => new ConflictException({
      code: 'REGISTRATION_CONFLICT',
      message: 'Organisation slug or email is unavailable',
    });
    const session = await this.connections.mongo.startSession();
    try {
      return await session.withTransaction(async () => {
        if (await this.users.exists({ emailNormalized }).session(session))
          throw conflict();
        const [organisation] = await this.organisations.create([{ slug, name, plan: 'starter' }], { session });
        const [user] = await this.users.create([{
          organisationId: organisation._id, emailNormalized, passwordHash,
          registrationEmail: emailNormalized, role: 'org_admin', active: true,
        }], { session });
        return { organisation, user };
      }, { writeConcern: { w: 'majority' } });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000)
        throw conflict();
      throw error;
    } finally {
      await session.endSession();
    }
  }

  /** Read the authoritative credential on every request; caching an allow would delay revocation. */
  activeKey(publicKeyId: string) {
    return this.keys
      .findOne({ publicKeyId, revokedAt: null })
      .select('+keyDigest')
      .read('primary')
      .lean()
      .exec();
  }

  /** A bound tenant query deliberately gives the same result for missing and foreign IDs. */
  private keyWithinTenant(principal: Principal, id: string) {
    return { ...tenantScope(principal), _id: new Types.ObjectId(id) };
  }

  async requireKey(principal: Principal, id: string) {
    const key = await this.keys
      .findOne(this.keyWithinTenant(principal, id))
      .read('primary')
      .lean()
      .exec();
    if (!key) throw new NotFoundException();
    return key;
  }

  async addKey(
    principal: Extract<Principal, { kind: 'user' }>,
    input: Pick<ApiKey, 'publicKeyId' | 'keyDigest' | 'label' | 'scopes'>,
  ) {
    await this.ensureIndexes();
    const key = await this.keys.create({
      ...input,
      ...tenantScope(principal),
      createdBy: principal.userId,
      createdAt: new Date(),
      revokedAt: null,
    });
    return keyMetadata(key);
  }

  async listKeys(principal: Principal, limit: number, cursor?: string) {
    let after = {};
    if (cursor) {
      const marker = await this.requireKey(
        principal,
        Buffer.from(cursor, 'base64url').toString('hex'),
      );
      after = {
        $or: [
          { createdAt: { $lt: marker.createdAt } },
          {
            createdAt: marker.createdAt,
            _id: { $lt: marker._id },
          },
        ],
      };
    }
    const records = await this.keys
      .find({ ...tenantScope(principal), ...after })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .read('primary')
      .lean()
      .exec();
    const data = records.slice(0, limit).map(keyMetadata);
    const last = data.at(-1);
    const nextCursor =
      records.length > limit && last
        ? Buffer.from(last.id, 'hex').toString('base64url')
        : null;
    return { data, page: { nextCursor } };
  }

  async revokeKey(principal: Principal, id: string): Promise<void> {
    await this.keys
      .updateOne(
        { ...this.keyWithinTenant(principal, id), revokedAt: null },
        { $set: { revokedAt: new Date() } },
        { writeConcern: { w: 'majority' } },
      )
      .exec();
  }

  async seed(
    organisationsToSeed: readonly (Organisation & {
      accounts: readonly (Pick<User, 'emailNormalized' | 'role'> & { passwordHash?: string })[];
    })[],
    passwordHash: string,
  ) {
    await this.ensureIndexes();
    const session = await this.connections.mongo.startSession();
    try {
      await session.withTransaction(async () => {
        for (const { accounts, ...organisation } of organisationsToSeed) {
          const record = await this.organisations
            .findOneAndUpdate(
              { slug: organisation.slug },
              { $setOnInsert: organisation },
              { upsert: true, returnDocument: 'after', session },
            )
            .orFail()
            .exec();
          for (const account of accounts) {
            const filter = {
              organisationId: record._id,
              emailNormalized: account.emailNormalized,
            };
            await this.users
              .updateOne(
                filter,
                {
                  $setOnInsert: {
                    ...filter,
                    role: account.role,
                    passwordHash: account.passwordHash ?? passwordHash,
                    active: true,
                  },
                },
                { upsert: true, session },
              )
              .exec();
          }
        }
      });
    } finally {
      await session.endSession();
    }
  }
}
