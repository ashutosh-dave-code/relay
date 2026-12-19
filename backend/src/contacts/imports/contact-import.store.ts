import { Injectable, NotFoundException } from '@nestjs/common';
import { Schema, Types } from 'mongoose';
import { InfrastructureConnections } from '../../infrastructure/connections.js';
import { tenantScope } from '../../identity/identity.js';
import type { Principal } from '../../identity/identity.js';
import { ContactStore } from '../contact.store.js';
import type { CsvRow } from './contact-csv.js';

export const importOutcomes = ['invalid', 'duplicate', 'imported'] as const;
type Outcome = (typeof importOutcomes)[number];

interface ContactImport {
  organisationId: Types.ObjectId;
  status: 'queued' | 'running' | 'completed' | 'failed';
  csv?: string;
  totalRows: number | null;
  processed: number;
  imported: number;
  duplicate: number;
  invalid: number;
  revision: number;
  error: { code: string; message: string } | null;
}

interface RowResult {
  organisationId: Types.ObjectId;
  importId: Types.ObjectId;
  rowNumber: number;
  outcome: Outcome;
  reason: string | null;
}

const schema = new Schema<ContactImport>(
  {
    organisationId: { type: Schema.Types.ObjectId, required: true },
    status: { type: String, required: true },
    // Uploads are capped at 8 MiB; store bounded UTF-8 data durably without sending it through Redis.
    csv: { type: String, select: false },
    totalRows: { type: Number, default: null },
    processed: { type: Number, default: 0 },
    imported: { type: Number, default: 0 },
    duplicate: { type: Number, default: 0 },
    invalid: { type: Number, default: 0 },
    revision: { type: Number, default: 0 },
    error: {
      type: new Schema({ code: String, message: String }, { _id: false }),
      default: null,
    },
  },
  { timestamps: true },
);
schema.index({ status: 1, _id: 1 });

const rowsSchema = new Schema<RowResult>({
  organisationId: { type: Schema.Types.ObjectId, required: true },
  importId: { type: Schema.Types.ObjectId, required: true },
  rowNumber: { type: Number, required: true },
  outcome: { type: String, enum: importOutcomes, required: true },
  reason: { type: String, default: null },
});
rowsSchema.index(
  { organisationId: 1, importId: 1, rowNumber: 1 },
  { unique: true },
);
rowsSchema.index({ organisationId: 1, importId: 1, outcome: 1, rowNumber: 1 });

export function presentImport(job: ContactImport & { _id: Types.ObjectId }) {
  const { status, totalRows, processed, imported, duplicate, invalid, error } =
    job;
  return {
    id: job._id.toHexString(),
    status,
    totalRows,
    processed,
    imported,
    duplicate,
    invalid,
    error,
  };
}

@Injectable()
export class ContactImportStore {
  constructor(
    private readonly connections: InfrastructureConnections,
    private readonly contacts: ContactStore,
  ) {}

  private get model() {
    return this.connections.mongo.model(
      'RelayContactImport',
      schema,
      'imports',
    );
  }

  private get rows() {
    return this.connections.mongo.model(
      'RelayContactImportRow',
      rowsSchema,
      'importRows',
    );
  }

  private indexes?: Promise<unknown>;

  ensureIndexes() {
    this.indexes ??= Promise.all([
      this.model.createIndexes(),
      this.rows.createIndexes(),
      this.contacts.ensureIndexes(),
    ]).catch((error: unknown) => {
      this.indexes = undefined;
      throw error;
    });
    return this.indexes;
  }

  stage(principal: Principal, csv: string) {
    return this.model.create({
      ...tenantScope(principal),
      csv,
      status: 'queued',
    });
  }

  async require(principal: Principal, id: Types.ObjectId) {
    const row = await this.model
      .findOne({ ...tenantScope(principal), _id: id })
      .lean()
      .exec();
    if (!row) throw new NotFoundException();
    return row;
  }

  async report(
    principal: Principal,
    id: Types.ObjectId,
    limit: number,
    after: number,
    outcome?: Outcome,
  ) {
    const rows = await this.rows
      .find({
        ...tenantScope(principal),
        importId: id,
        rowNumber: { $gt: after },
        outcome: outcome ?? { $in: ['invalid', 'duplicate'] },
      })
      .sort({ rowNumber: 1 })
      .limit(limit + 1)
      .lean()
      .exec();
    const data = rows
      .slice(0, limit)
      .map(({ rowNumber, outcome, reason }) => ({
        rowNumber,
        outcome,
        reason,
      }));
    return {
      data,
      page: {
        nextCursor:
          rows.length > limit ? (data.at(-1)?.rowNumber ?? null) : null,
      },
    };
  }

  recoverable() {
    return this.model
      .find({ status: { $in: ['queued', 'running'] } })
      .select('_id')
      .sort({ _id: 1 })
      .limit(50)
      .lean()
      .exec();
  }

  load(id: Types.ObjectId) {
    return this.model.findById(id).select('+csv').lean().exec();
  }

  start(id: Types.ObjectId, totalRows: number) {
    return this.model
      .updateOne(
        { _id: id, status: 'queued' },
        { $set: { totalRows, status: 'running' } },
      )
      .exec();
  }

  progress(id: Types.ObjectId) {
    return this.model.findById(id).select('status processed').lean().exec();
  }

  /** Commit contacts, row outcomes, and the cursor together so a retry never replays a committed batch. */
  async applyBatch(
    id: Types.ObjectId,
    organisationId: Types.ObjectId,
    offset: number,
    rows: readonly CsvRow[],
  ) {
    const session = await this.connections.mongo.startSession();
    try {
      await session.withTransaction(async () => {
        // The first write serializes competing/stalled workers before either can change contacts.
        const filter = {
          _id: id,
          organisationId,
          status: 'running' as const,
          processed: offset,
        };
        const claimed = await this.model
          .updateOne(filter, { $inc: { revision: 1 } }, { session })
          .exec();
        if (!claimed.matchedCount) return;
        const valid = rows.flatMap((row) =>
          'contact' in row ? [row.contact] : [],
        );
        const duplicates = await this.contacts.insertImportBatch(
          organisationId,
          valid,
          session,
        );
        let next = 0;
        const counts = { invalid: 0, duplicate: 0, imported: 0 };
        const results = rows.map((row): RowResult => {
          let outcome: Outcome = 'invalid';
          let reason: string | null = 'reason' in row ? row.reason : null;
          if ('contact' in row) {
            outcome = duplicates[next++] ? 'duplicate' : 'imported';
            if (outcome === 'duplicate')
              reason = 'Address already exists in this organisation';
          }
          counts[outcome]++;
          return {
            organisationId,
            importId: id,
            rowNumber: row.number,
            outcome,
            reason,
          };
        });
        await this.rows.insertMany(results, { session, ordered: true });
        await this.model
          .updateOne(
            filter,
            { $inc: { ...counts, processed: rows.length } },
            { session },
          )
          .exec();
      });
    } finally {
      await session.endSession();
    }
  }

  complete(id: Types.ObjectId, total: number) {
    return this.model
      .updateOne(
        { _id: id, status: 'running', processed: total },
        { $set: { status: 'completed' }, $unset: { csv: 1 } },
      )
      .exec();
  }

  fail(id: Types.ObjectId, code: string, message: string) {
    return this.model
      .updateOne(
        { _id: id, status: { $in: ['queued', 'running'] } },
        {
          $set: { status: 'failed', error: { code, message } },
          $unset: { csv: 1 },
        },
      )
      .exec();
  }
}
