import { isEmail } from 'class-validator';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

export type VariableValue = string | number | boolean;
export type VariableValues = Record<string, VariableValue>;
export const variableName = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

export class ContactValidationError extends Error {}

export interface ContactData {
  name: string;
  emailNormalized: string | null;
  phoneE164: string | null;
  tags: string[];
  attributes: VariableValues;
}

/** Only scalar own properties can become template substitutions; no property traversal. */
export function variableValues(input: unknown): VariableValues {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ContactValidationError(
      'Variables must be an object of scalar values',
    );
  }
  const entries = Object.entries(input);
  if (entries.length > 50)
    throw new ContactValidationError('At most 50 variables are allowed');
  const values: VariableValues = {};
  for (const [key, value] of entries) {
    if (!variableName.test(key) || ['constructor', 'prototype'].includes(key)) {
      throw new ContactValidationError('Invalid variable name');
    }
    if (
      (typeof value === 'string' && value.length <= 1000) ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      typeof value === 'boolean'
    )
      values[key] = value;
    else
      throw new ContactValidationError(
        'Variables must be strings, finite numbers, or booleans',
      );
  }
  return values;
}

export function normalizeTag(tag: string): string {
  const value = tag.trim().toLowerCase();
  if (!value || value.length > 64)
    throw new ContactValidationError('Tags must be 1–64 characters');
  return value;
}

/** Shared by HTTP and the CSV worker so deduplication uses exactly the same addresses. */
export function normalizeContact(input: {
  name: string;
  email?: string | null;
  phone?: string | null;
  tags?: string[];
  attributes?: unknown;
}): ContactData {
  const name = input.name.trim();
  if (!name || name.length > 120)
    throw new ContactValidationError('Name must be 1–120 characters');
  const email = input.email?.trim().toLowerCase() ?? null;
  if (email !== null && (email.length > 254 || !isEmail(email))) {
    throw new ContactValidationError('Email address is invalid');
  }
  let phone: string | null = null;
  if (input.phone != null) {
    const raw = input.phone.trim();
    const parsed =
      raw.length <= 40 && raw.startsWith('+')
        ? parsePhoneNumberFromString(raw, { extract: false })
        : undefined;
    if (!parsed?.isValid() || parsed.ext) {
      throw new ContactValidationError(
        'Use a valid international phone number without an extension',
      );
    }
    phone = parsed.number;
  }
  if (email === null && phone === null)
    throw new ContactValidationError('Email or phone is required');
  const tags = input.tags ?? [];
  if (tags.length > 30)
    throw new ContactValidationError('At most 30 tags are allowed');
  return {
    name,
    emailNormalized: email,
    phoneE164: phone,
    tags: [...new Set(tags.map(normalizeTag))],
    attributes:
      input.attributes === undefined ? {} : variableValues(input.attributes),
  };
}
