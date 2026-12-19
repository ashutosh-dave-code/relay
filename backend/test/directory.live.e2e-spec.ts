const base = process.env.RELAY_DIRECTORY_TEST_URL;
const password = process.env.RELAY_SEED_PASSWORD;

function record(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    throw new Error('Expected JSON object');
  return Object.fromEntries(Object.entries(input));
}

function value(input: unknown): string {
  if (typeof input !== 'string')
    throw new Error('Expected string response field');
  return input;
}

async function call(
  path: string,
  status: number,
  options: {
    token?: string;
    key?: string;
    method?: string;
    body?: object | FormData;
  } = {},
) {
  const { token, key, method, body } = options;
  const headers = new Headers();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (key) headers.set('X-API-Key', key);
  if (body && !(body instanceof FormData))
    headers.set('Content-Type', 'application/json');
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body instanceof FormData ? body : body && JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  expect(response.status, path).toBe(status);
  if (status === 204) return { json: {}, headers: response.headers };
  const json = record(await response.json());
  return { json, headers: response.headers };
}

async function login(organisationSlug: string, email: string) {
  const { json } = await call('/auth/login', 200, {
    method: 'POST',
    body: { organisationSlug, email, password, mode: 'bearer' },
  });
  return value(record(json.data).token);
}

/** Use only an isolated, seeded Compose database; this suite writes real contacts and jobs. */
describe.skipIf(!base || !password)(
  'Directory API with a real Mongo/Redis worker',
  () => {
    let a: string;
    let b: string;
    let admin: string;
    let operator: string;

    beforeAll(async () => {
      [a, b, admin, operator] = await Promise.all([
        login('starter-demo', 'member@starter.example.test'),
        login('growth-demo', 'member@growth.example.test'),
        login('starter-demo', 'admin@starter.example.test'),
        login('starter-demo', 'operator@relay.example.test'),
      ]);
    }, 20000);

    async function upload(
      csv: string,
      token: string,
      status = 202,
      name = 'contacts.csv',
    ) {
      const form = new FormData();
      form.append('file', new Blob([csv], { type: 'text/csv' }), name);
      const { json, headers } = await call('/contact-imports', status, {
        token,
        method: 'POST',
        body: form,
      });
      if (status !== 202) return value(record(json.error).code);
      const data = record(json.data);
      const id = value(data.id);
      expect(data.status).toBe('queued');
      expect(headers.get('location')).toBe(`/api/v1/contact-imports/${id}`);
      return id;
    }

    async function finished(id: string) {
      for (let attempt = 0; attempt < 240; attempt++) {
        const { json } = await call(`/contact-imports/${id}`, 200, {
          token: a,
        });
        const data = record(json.data);
        if (data.status === 'completed' || data.status === 'failed')
          return data;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error('Worker did not complete import');
    }

    it('allows members to manage contacts, deduplicates both addresses, and preserves opt-out', async () => {
      const first = await call('/contacts', 201, {
        token: a,
        method: 'POST',
        body: {
          name: 'Ada',
          email: 'Ada@example.test',
          phone: '+1 (202) 555-0123',
          tags: ['Team'],
        },
      });
      const id = value(record(first.json.data).id);
      expect(first.json.data).toMatchObject({
        email: 'ada@example.test',
        phone: '+12025550123',
        tags: ['team'],
      });
      await call('/contacts', 409, {
        token: a,
        method: 'POST',
        body: { name: 'Duplicate', email: 'ADA@example.test' },
      });
      await call('/contacts', 409, {
        token: a,
        method: 'POST',
        body: { name: 'Duplicate', phone: '+12025550123' },
      });
      await call('/contacts', 201, {
        token: b,
        method: 'POST',
        body: { name: 'Separate tenant', email: 'ada@example.test' },
      });
      await call(`/contacts/${id}`, 404, { token: b });
      await call('/contacts', 403, { token: operator });
      await call(`/contacts/${id}`, 200, {
        token: a,
        method: 'PATCH',
        body: { tags: ['updated'] },
      });
      const firstOptOut = await call(`/contacts/${id}/opt-out`, 200, {
        token: a,
        method: 'POST',
      });
      const optedOutAt = value(record(firstOptOut.json.data).optedOutAt);
      const second = await call(`/contacts/${id}/opt-out`, 200, {
        token: a,
        method: 'POST',
      });
      expect(record(second.json.data).optedOutAt).toBe(optedOutAt);
      const readOnly = await call('/api-keys', 201, {
        token: admin,
        method: 'POST',
        body: {
          label: 'Contact read',
          scopes: ['contacts:read'],
        },
      });
      const key = value(record(readOnly.json.data).secret);
      await call(`/contacts/${id}`, 200, { key });
      await call(`/contacts/${id}`, 403, {
        key,
        method: 'PATCH',
        body: { name: 'Not authorized' },
      });
      await call(`/contacts/${id}`, 204, { token: a, method: 'DELETE' });
      await call(`/contacts/${id}`, 404, { token: a });
    }, 25000);

    it('imports valid rows and reports invalid/duplicate rows without crossing tenant boundaries', async () => {
      const id = await upload(
        'name,email,tags\n"Case, One",Case@example.test,group;red\nCase two,CASE@example.test,group\nBad,invalid,group\nOpted out,ada@example.test,group',
        a,
      );
      expect(await finished(id)).toMatchObject({
        status: 'completed',
        totalRows: 4,
        processed: 4,
        imported: 1,
        invalid: 1,
        duplicate: 2,
      });
      await call(`/contact-imports/${id}`, 404, { token: b });
      await call(`/contact-imports/${id}/report`, 404, { token: b });
      const { json } = await call(
        `/contact-imports/${id}/report?limit=1`,
        200,
        { token: a },
      );
      expect(json).toMatchObject({
        data: [{ rowNumber: 3, outcome: 'duplicate' }],
        page: { nextCursor: 3 },
      });
      const report = await call(
        `/contact-imports/${id}/report?cursor=3&outcome=invalid`,
        200,
        { token: a },
      );
      expect(report.json.data).toEqual([
        {
          rowNumber: 4,
          outcome: 'invalid',
          reason: 'Email address is invalid',
        },
      ]);
    }, 70000);

    it('deduplicates concurrent imports of the same address across workers', async () => {
      const ids = await Promise.all([
        upload('name,email\nRace A,race@example.test', a),
        upload('name,email\nRace B,RACE@example.test', a),
      ]);
      const results = await Promise.all(ids.map(finished));
      expect(results.map((result) => result.status)).toEqual([
        'completed',
        'completed',
      ]);
    expect(results.filter((result) => result.duplicate === 1)).toHaveLength(1);
    expect(results.filter((result) => result.duplicate === 0)).toHaveLength(1);
    }, 70000);

    it('rejects file size and format errors and writes nothing for more than 20,000 rows', async () => {
      expect(
        await upload('name,email\nA,a@example.test', a, 400, 'contacts.txt'),
      ).toBe('INVALID_CSV');
      expect(await upload('a'.repeat(8 * 1024 * 1024 + 1), a, 413)).toBe(
        'PAYLOAD_TOO_LARGE',
      );
      const bad = await upload('unexpected,header\nA,a@example.test', a);
      expect(await finished(bad)).toMatchObject({
        status: 'failed',
        processed: 0,
        error: { code: 'INVALID_CSV' },
      });
      const over = await upload(
        'name,email,tags\n' +
          'A,overflow@example.test,overflow\n'.repeat(20_001),
        a,
      );
      expect(await finished(over)).toMatchObject({
        status: 'failed',
        processed: 0,
        error: { code: 'ROW_LIMIT_EXCEEDED' },
      });
      const list = await call('/contacts?tag=overflow', 200, { token: a });
      expect(list.json.data).toEqual([]);
    }, 70000);

    it('processes a full 20,000-row import through BullMQ', async () => {
      const csv =
        'name,email,tags\n' +
        Array.from(
          { length: 20_000 },
          (_, i) => `Contact ${i},mass-${i}@example.test,mass`,
        ).join('\n');
      const id = await upload(csv, a);
      expect(await finished(id)).toMatchObject({
        status: 'completed',
        totalRows: 20_000,
        processed: 20_000,
        imported: 20_000,
        duplicate: 0,
        invalid: 0,
      });
    }, 90000);

    it('supports member template CRUD, missing-variable reasons, and foreign/scope restrictions', async () => {
      const body = 'Hi {{firstName}}, class at {{time}}';
      const created = await call('/templates', 201, {
        token: a,
        method: 'POST',
        body: { name: 'Class', body },
      });
      const id = value(record(created.json.data).id);
      const complete = await call('/templates/preview', 200, {
        token: a,
        method: 'POST',
        body: { body, variables: { firstName: 'Ada', time: '9am' } },
      });
      expect(complete.json.data).toEqual({
        rendered: 'Hi Ada, class at 9am',
        missingVariables: [],
        reason: null,
      });
      const missing = await call('/templates/preview', 200, {
        token: a,
        method: 'POST',
        body: { body, variables: { firstName: 'Ada' } },
      });
      expect(missing.json.data).toMatchObject({
        rendered: null,
        missingVariables: ['time'],
        reason: { code: 'MISSING_TEMPLATE_VARIABLE' },
      });
      await call(`/templates/${id}`, 404, {
        token: b,
        method: 'PATCH',
        body: { name: 'foreign' },
      });
      const changed = await call(`/templates/${id}`, 200, {
        token: a,
        method: 'PATCH',
        body: { name: 'Updated' },
      });
      expect(changed.json.data).toMatchObject({ version: 2, name: 'Updated' });
      await call(`/templates/${id}`, 204, { token: a, method: 'DELETE' });
    }, 15000);
  },
);
