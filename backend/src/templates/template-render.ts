import { ContactValidationError } from '../contacts/contact-data.js';
import type { VariableValues } from '../contacts/contact-data.js';

const token = /\{\{[ \t]*([A-Za-z][A-Za-z0-9_]{0,63})[ \t]*\}\}/g;

export function templateVariables(body: string): string[] {
  const remaining = body.replace(token, '');
  if (!body.trim() || remaining.includes('{{') || remaining.includes('}}')) {
    throw new ContactValidationError(
      'Use nonempty text and placeholders like {{firstName}}',
    );
  }
  const variables = [
    ...new Set(Array.from(body.matchAll(token), (match) => match[1])),
  ];
  if (variables.some((name) => ['constructor', 'prototype'].includes(name))) {
    throw new ContactValidationError('Invalid template variable name');
  }
  return variables;
}

/** Render plain text once; missing placeholders produce a reusable campaign skip reason. */
export function renderTemplate(body: string, values: VariableValues) {
  const missingVariables = templateVariables(body).filter(
    (name) => !Object.hasOwn(values, name),
  );
  if (missingVariables.length) {
    return {
      rendered: null,
      missingVariables,
      reason: {
        code: 'MISSING_TEMPLATE_VARIABLE',
        message: `Missing variables: ${missingVariables.join(', ')}`,
      },
    };
  }
  return {
    rendered: body.replace(token, (_, name: string) => String(values[name])),
    missingVariables,
    reason: null,
  };
}
