import { parse } from 'csv-parse/sync';
import { ContactValidationError, normalizeContact } from '../contact-data.js';
import type { ContactData } from '../contact-data.js';

export const maxCsvBytes = 8 * 1024 * 1024;
export const maxCsvRows = 20_000;
export const importBatchSize = 250;

export class CsvFileError extends Error {
  constructor(
    readonly code: 'INVALID_CSV' | 'ROW_LIMIT_EXCEEDED',
    message: string,
  ) {
    super(message);
  }
}

export type CsvRow =
  { number: number; contact: ContactData } | { number: number; reason: string };

function readRecord(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    !value.every((field: unknown) => typeof field === 'string')
  ) {
    throw new CsvFileError('INVALID_CSV', 'Malformed CSV record');
  }
  return value;
}

/** Fully preflight structure and limits before a worker can commit its first batch. */
export function parseContactCsv(csv: string): CsvRow[] {
  if (csv.includes('\0'))
    throw new CsvFileError(
      'INVALID_CSV',
      'CSV must not contain NUL characters',
    );
  let records: unknown;
  let count = 0;
  try {
    records = parse(csv, {
      bom: true,
      relax_column_count: true,
      max_record_size: 32_768,
      on_record(record: string[]) {
        if (++count > maxCsvRows + 1) {
          throw new CsvFileError(
            'ROW_LIMIT_EXCEEDED',
            `CSV may contain at most ${maxCsvRows} data rows`,
          );
        }
        return record;
      },
    });
  } catch (error) {
    if (error instanceof CsvFileError) throw error;
    throw new CsvFileError(
      'INVALID_CSV',
      'CSV is malformed or a record exceeds the size limit',
    );
  }
  if (!Array.isArray(records) || !records.length)
    throw new CsvFileError('INVALID_CSV', 'CSV header is required');
  const header = readRecord(records[0]).map((field) =>
    field.trim().toLowerCase(),
  );
  if (
    new Set(header).size !== header.length ||
    !header.includes('name') ||
    (!header.includes('email') && !header.includes('phone')) ||
    header.some((field) => !['name', 'email', 'phone', 'tags'].includes(field))
  ) {
    throw new CsvFileError(
      'INVALID_CSV',
      'Use a name column, email or phone, and optional tags',
    );
  }
  const index = (column: string) => header.indexOf(column);
  return records.slice(1).map((value: unknown, i): CsvRow => {
    const number = i + 2;
    const row = readRecord(value);
    if (row.length !== header.length)
      return { number, reason: 'Column count does not match the header' };
    const email = row[index('email')]?.trim() || null;
    const phone = row[index('phone')]?.trim() || null;
    const tags = row[index('tags')]
      ?.split(';')
      .map((tag) => tag.trim())
      .filter(Boolean);
    try {
      return {
        number,
        contact: normalizeContact({
          name: row[index('name')],
          email,
          phone,
          tags,
        }),
      };
    } catch (error) {
      if (!(error instanceof ContactValidationError)) throw error;
      return { number, reason: error.message };
    }
  });
}
