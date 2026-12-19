import { Schema } from 'mongoose';
import type { Types } from 'mongoose';
import type { VariableValues } from '../contacts/contact-data.js';

export const campaignStates = [
  'Draft',
  'Scheduled',
  'Running',
  'Paused',
  'Completed',
  'Cancelled',
] as const;
export type CampaignState = (typeof campaignStates)[number];
export const pendingStatuses = ['queued', 'retrying'] as const;
export const messageStatuses = [
  ...pendingStatuses,
  'sent',
  'failed',
  'skipped',
] as const;
export type MessageStatus = (typeof messageStatuses)[number];

export interface DraftFields {
  name: string;
  templateId: Types.ObjectId;
  tags: string[];
  variables: VariableValues;
}

export interface Campaign extends DraftFields {
  organisationId: Types.ObjectId;
  templateSnapshot?: { body: string; version: number };
  status: CampaignState;
  scheduledAt: Date | null;
  startedAt: Date | null;
  sealedAt: Date | null;
  finishedAt: Date | null;
  materializationCursor: Types.ObjectId | null;
  materializedAt: Date | null;
  cleanedAt: Date | null;
  targeted: number;
  admissionVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface DeliveryMessage {
  organisationId: Types.ObjectId;
  campaignId: Types.ObjectId;
  contactId: Types.ObjectId;
  providerKey: string;
  to: string | null;
  body: string | null;
  status: MessageStatus;
  reasonCode?: string;
  reason?: string;
  nextAttemptAt: Date;
  attemptsUsed: number;
  leaseUntil: Date;
  leaseToken?: string;
  admissionToken?: string;
  terminalAt?: Date;
  sentAt?: Date;
}

export const campaignSchema = new Schema<Campaign>(
  {
    organisationId: { type: Schema.Types.ObjectId, required: true },
    name: { type: String, required: true },
    templateId: { type: Schema.Types.ObjectId, required: true },
    templateSnapshot: {
      type: new Schema({ body: String, version: Number }, { _id: false }),
    },
    tags: { type: [String], required: true },
    variables: { type: Schema.Types.Mixed, default: () => ({}) },
    status: { type: String, enum: campaignStates, default: 'Draft' },
    scheduledAt: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    sealedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    materializationCursor: { type: Schema.Types.ObjectId, default: null },
    materializedAt: { type: Date, default: null },
    cleanedAt: { type: Date, default: null },
    targeted: { type: Number, default: 0 },
    admissionVersion: { type: Number, default: 0 },
  },
  { timestamps: true, minimize: false },
);
campaignSchema.index({ organisationId: 1, _id: -1 });
campaignSchema.index({ status: 1, scheduledAt: 1 });
campaignSchema.index({ status: 1, sealedAt: 1, materializedAt: 1 });
campaignSchema.index({ status: 1, cleanedAt: 1 });

export const messageSchema = new Schema<DeliveryMessage>({
  organisationId: { type: Schema.Types.ObjectId, required: true },
  campaignId: { type: Schema.Types.ObjectId, required: true },
  contactId: { type: Schema.Types.ObjectId, required: true },
  providerKey: { type: String, required: true },
  to: { type: String, default: null },
  body: { type: String, default: null },
  status: { type: String, enum: messageStatuses, required: true },
  reasonCode: String,
  reason: String,
  nextAttemptAt: { type: Date, required: true },
  attemptsUsed: { type: Number, default: 0 },
  leaseUntil: { type: Date, default: () => new Date(0) },
  leaseToken: String,
  admissionToken: String,
  terminalAt: Date,
  sentAt: Date,
});
messageSchema.index(
  { organisationId: 1, campaignId: 1, contactId: 1 },
  { unique: true },
);
messageSchema.index({
  organisationId: 1,
  campaignId: 1,
  status: 1,
  nextAttemptAt: 1,
  _id: 1,
});
messageSchema.index({ status: 1, attemptsUsed: 1, leaseUntil: 1 });
// Operator pages count pending rows by prefix and scan only recent terminal outcomes.
messageSchema.index({ organisationId: 1, status: 1, terminalAt: 1 });
// Keep retry-only turns from walking the untouched first-attempt backlog.
messageSchema.index(
  { organisationId: 1, campaignId: 1, status: 1, nextAttemptAt: 1, _id: 1 },
  {
    name: 'ready_retries',
    partialFilterExpression: { attemptsUsed: { $gt: 0 } },
  },
);
