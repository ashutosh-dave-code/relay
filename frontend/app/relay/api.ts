export type Role = "org_admin" | "org_member" | "platform_operator";
type Plan = "starter" | "growth";
export type Variables = Record<string, string | number | boolean>;
export const campaignStates = [
  "Draft",
  "Scheduled",
  "Running",
  "Paused",
  "Completed",
  "Cancelled",
] as const;
export type CampaignState = (typeof campaignStates)[number];
export const bucketNames = [
  "queued",
  "sent",
  "retrying",
  "failed",
  "skipped",
] as const;
export const scopes = [
  "contacts:read",
  "contacts:write",
  "templates:read",
  "templates:write",
  "campaigns:read",
  "campaigns:write",
  "campaigns:send",
] as const;
export type Scope = (typeof scopes)[number];

export interface Profile {
  userId: string;
  role: Role;
  organisation: {
    id: string;
    slug: string;
    name: string;
    plan: Plan;
    messagesPerSecond: number;
  };
}
export interface Contact {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  tags: string[];
  attributes: Variables;
  optedOutAt: string | null;
}
export interface Template {
  id: string;
  name: string;
  body: string;
  version: number;
  updatedAt: string;
}
export interface Campaign {
  id: string;
  name: string;
  templateId: string;
  tags: string[];
  variables: Variables;
  status: CampaignState;
  targeted: number;
  initializing: boolean;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}
export interface Progress extends Record<(typeof bucketNames)[number], number> {
  campaignId: string;
  status: CampaignState;
  targeted: number;
  initializing: boolean;
  organisationSendingPaused: boolean;
  sendRate: number;
  averageSendRate: number | null;
  pendingRetries: number;
  cumulativeRetries: number;
  measuredAt: string;
}
type ApiProblem = { code: string; message: string };
export interface ImportJob {
  id: string;
  status: "queued" | "running" | "completed" | "failed";
  totalRows: number | null;
  processed: number;
  imported: number;
  duplicate: number;
  invalid: number;
  error: ApiProblem | null;
}
export interface ImportRow {
  rowNumber: number;
  outcome: "imported" | "invalid" | "duplicate";
  reason?: string | null;
}
export interface ApiKey {
  id: string;
  label: string;
  scopes: Scope[];
  createdAt: string;
  revokedAt: string | null;
}
export interface IssuedKey extends ApiKey {
  secret: string;
}
export interface OrganisationMetric {
  organisationId: string;
  slug: string;
  name: string;
  plan: Plan;
  messagesPerSecond: number;
  sendingPaused: boolean;
  queueDepth: number;
  throughput: number;
  failureRate: number;
}
export interface Preview {
  rendered: string | null;
  missingVariables: string[];
  reason: ApiProblem | null;
}
export interface Page<T> {
  data: T[];
  nextCursor: string | number | null;
}
type Validator<T> = (value: unknown) => value is T;
export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string";
const nullableText = (value: unknown): value is string | null =>
  value === null || text(value);
const number = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const count = (value: unknown): value is number =>
  number(value) && Number.isSafeInteger(value);
const boolean = (value: unknown) => typeof value === "boolean";
function oneOf<T extends string>(
  value: unknown,
  items: readonly T[],
): value is T {
  return items.some((item) => item === value);
}
function array<T>(value: unknown, validator: Validator<T>): value is T[] {
  return Array.isArray(value) && value.every(validator);
}
const plan = (value: unknown): value is Plan =>
  oneOf(value, ["starter", "growth"]);
const fields = (value: Record<string, unknown>, ...keys: string[]) =>
  keys.every((key) => text(value[key]));
export const isProblem = (v: unknown): v is ApiProblem =>
  isObject(v) && text(v.code) && text(v.message);
const isVariables = (v: unknown): v is Variables =>
  isObject(v) &&
  Object.values(v).every(
    (item) =>
      text(item) ||
      boolean(item) ||
      (typeof item === "number" && Number.isFinite(item)),
  );
export const isProfile = (v: unknown): v is Profile =>
  isObject(v) &&
  text(v.userId) &&
  oneOf(v.role, ["org_admin", "org_member", "platform_operator"]) &&
  isObject(v.organisation) &&
  fields(v.organisation, "id", "name", "slug") &&
  plan(v.organisation.plan) &&
  count(v.organisation.messagesPerSecond);
export const isContact = (v: unknown): v is Contact =>
  isObject(v) &&
  fields(v, "id", "name") &&
  nullableText(v.email) &&
  nullableText(v.phone) &&
  array(v.tags, text) &&
  isVariables(v.attributes) &&
  nullableText(v.optedOutAt);
export const isTemplate = (v: unknown): v is Template =>
  isObject(v) &&
  fields(v, "id", "name", "body", "updatedAt") &&
  count(v.version);
export const isCampaign = (v: unknown): v is Campaign =>
  isObject(v) &&
  fields(v, "id", "name", "templateId", "updatedAt") &&
  array(v.tags, text) &&
  isVariables(v.variables) &&
  oneOf(v.status, campaignStates) &&
  count(v.targeted) &&
  boolean(v.initializing) &&
  nullableText(v.scheduledAt) &&
  nullableText(v.startedAt) &&
  nullableText(v.finishedAt);
export function isProgress(v: unknown): v is Progress {
  if (
    !isObject(v) ||
    !fields(v, "campaignId", "measuredAt") ||
    !oneOf(v.status, campaignStates) ||
    !count(v.targeted) ||
    !number(v.sendRate) ||
    (v.averageSendRate !== null && !number(v.averageSendRate)) ||
    !boolean(v.initializing) ||
    !boolean(v.organisationSendingPaused) ||
    !count(v.pendingRetries) ||
    !count(v.cumulativeRetries)
  )
    return false;
  const buckets = bucketNames.map((bucket) => v[bucket]);
  return (
    buckets.every(count) &&
    buckets.reduce((sum, value) => sum + value, 0) === v.targeted
  );
}
export const isImport = (v: unknown): v is ImportJob =>
  isObject(v) &&
  text(v.id) &&
  oneOf(v.status, ["queued", "running", "completed", "failed"]) &&
  count(v.processed) &&
  count(v.imported) &&
  count(v.duplicate) &&
  count(v.invalid) &&
  (v.totalRows === null || count(v.totalRows)) &&
  (v.error === null || isProblem(v.error));
export const isImportRow = (v: unknown): v is ImportRow =>
  isObject(v) &&
  count(v.rowNumber) &&
  oneOf(v.outcome, ["imported", "invalid", "duplicate"]) &&
  (v.reason === undefined || nullableText(v.reason));
const isScope = (v: unknown): v is Scope => oneOf(v, scopes);
export const isKey = (v: unknown): v is ApiKey =>
  isObject(v) &&
  fields(v, "id", "label", "createdAt") &&
  array(v.scopes, isScope) &&
  nullableText(v.revokedAt);
export const isIssuedKey = (v: unknown): v is IssuedKey =>
  isObject(v) && text(v.secret) && isKey(v);
export const isMetric = (v: unknown): v is OrganisationMetric =>
  isObject(v) &&
  fields(v, "organisationId", "slug", "name") &&
  plan(v.plan) &&
  count(v.messagesPerSecond) &&
  boolean(v.sendingPaused) &&
  count(v.queueDepth) &&
  number(v.throughput) &&
  number(v.failureRate) &&
  v.failureRate <= 1;
export const isPreview = (v: unknown): v is Preview =>
  isObject(v) &&
  nullableText(v.rendered) &&
  array(v.missingVariables, text) &&
  (v.reason === null || isProblem(v.reason));

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export const sessionExpiredEvent = "relay:session-expired";
export const apiPath = (path: string) => `/api/v1${path}`;
export const route = (path: string, id: string) =>
  `${path}/${encodeURIComponent(id)}`;
export const isId = (value: string) => /^[a-f\d]{24}$/i.test(value);

interface RequestOptions {
  method?: "POST" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
}

/** Browser auth is same-origin and HttpOnly; do not synthesize authentication headers. */
async function request(
  path: string,
  options: RequestOptions = {},
): Promise<unknown> {
  const { method, body, signal } = options;
  const multipart = body instanceof FormData;
  const timeout = AbortSignal.timeout(multipart ? 60_000 : 20_000);
  let response: Response;
  try {
    response = await fetch(apiPath(path), {
      method,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        ...(body !== undefined && !multipart
          ? { "Content-Type": "application/json" }
          : {}),
      },
      body:
        body === undefined
          ? undefined
          : multipart
            ? body
            : JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(
      0,
      "Could not reach Relay. Check your connection and retry.",
    );
  }
  if (response.status === 204) return null;
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (
      response.status === 401 &&
      !signal?.aborted &&
      path !== "/auth/login" &&
      path !== "/auth/me"
    )
      window.dispatchEvent(new Event(sessionExpiredEvent));
    const message =
      response.status === 401
        ? path === "/auth/login"
          ? "Sign-in failed. Check your organisation, email, and password."
          : "Your session has expired."
        : response.status === 429
          ? "Too many requests. Wait a moment and try again."
          : response.status >= 500
            ? "Relay is temporarily unavailable. Try again shortly."
            : isObject(result) && isProblem(result.error)
              ? result.error.message
              : "The request could not be completed.";
    throw new ApiError(response.status, message);
  }
  return result;
}
export function readData<T>(value: unknown, validator: Validator<T>) {
  if (isObject(value) && validator(value.data)) return value.data;
  throw new ApiError(0, "Relay returned an unexpected response.");
}
export async function data<T>(
  path: string,
  validator: Validator<T>,
  options?: RequestOptions,
) {
  return readData(await request(path, options), validator);
}
export async function page<T>(
  path: string,
  validator: Validator<T>,
  signal?: AbortSignal,
): Promise<Page<T>> {
  const v = await request(path, { signal });
  if (
    isObject(v) &&
    array(v.data, validator) &&
    isObject(v.page) &&
    (v.page.nextCursor === null ||
      text(v.page.nextCursor) ||
      count(v.page.nextCursor))
  ) {
    return { data: v.data, nextCursor: v.page.nextCursor };
  }
  throw new ApiError(0, "Relay returned an unexpected list.");
}
export async function action(path: string, method: "POST" | "DELETE") {
  await request(path, { method });
}
export function messageOf(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong.";
}
export function parseVariables(raw: string): Variables {
  if (!raw.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("Variables must be a valid JSON object.");
  }
  if (!isVariables(value))
    throw new Error(
      "Variables must be an object of strings, numbers, or booleans.",
    );
  const names = Object.keys(value);
  if (names.length > 50) throw new Error("Use at most 50 variables.");
  if (
    names.some(
      (name) =>
        !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ||
        ["constructor", "prototype"].includes(name),
    )
  )
    throw new Error(
      "Variable names must start with a letter and contain only letters, numbers, or underscores.",
    );
  return value;
}
export function readTags(form: FormData, required = false) {
  const tags = [
    ...new Set(
      form.getAll("tag")
        .filter(text)
        .map((tag) => tag.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (required && tags.length === 0)
    throw new Error("Enter at least one audience tag.");
  if (tags.length > 30 || tags.some((tag) => tag.length > 64))
    throw new Error("Use up to 30 tags, with at most 64 characters per tag.");
  return tags;
}
