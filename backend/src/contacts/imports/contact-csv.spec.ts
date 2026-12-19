import { normalizeContact } from '../contact-data.js';
import { parseContactCsv } from './contact-csv.js';

describe('Contact import preflight', () => {
  it('handles UTF-8 BOM, quoting, embedded newlines, CRLF, and shared contact normalization', () => {
    const rows = parseContactCsv(
      '\ufeffname,email,phone,tags\r\n"Jane, Jr.\nSecond line",JANE@example.test,+1 (202) 555-0123,"Class;class;Team"\r\n',
    );
    expect(rows).toEqual([
      {
        number: 2,
        contact: normalizeContact({
          name: 'Jane, Jr.\nSecond line',
          email: 'jane@example.test',
          phone: '+12025550123',
          tags: ['class', 'team'],
        }),
      },
    ]);
  });

  it('preserves row numbers and reasons for bad addresses and column counts', () => {
    expect(
      parseContactCsv(
        'name,email\nBad,no-email\nMissing\nGood,good@example.test',
      ),
    ).toEqual([
      { number: 2, reason: 'Email address is invalid' },
      { number: 3, reason: 'Column count does not match the header' },
      {
        number: 4,
        contact: normalizeContact({ name: 'Good', email: 'good@example.test' }),
      },
    ]);
  });

  it('rejects malformed or oversized record sets before yielding any contacts', () => {
    expect(() =>
      parseContactCsv('name,email\n"unfinished,one@example.test'),
    ).toThrow('CSV is malformed');
    expect(() =>
      parseContactCsv('email,tags\none@example.test,student'),
    ).toThrow('Use a name column');
    expect(() =>
      parseContactCsv('name,email\n' + 'A,a@example.test\n'.repeat(20_001)),
    ).toThrow('CSV may contain at most 20000 data rows');
  });
});
