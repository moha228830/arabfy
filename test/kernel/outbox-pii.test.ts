// EVT-2: no event can be written with personal data. The rule: a payload is a
// flat object; no key reads as personal data (name, phone, email, address,
// free text); every value is an id (UUID), an enum-like token, a safe integer,
// a boolean or null, or an array of ids/tokens. Free text is refused.
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { z } from 'zod';
import { appendEvent, FORBIDDEN_KEY_WORDS } from '../../src/kernel/events/index.ts';
import { isAppError } from '../../src/kernel/errors.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let storeId: string;

beforeAll(async () => {
  td = await createTestDatabase();
  storeId = await insertStore(td, 'pii-a');
});

afterAll(async () => {
  await td.drop();
});

async function attempt(payload: unknown): Promise<unknown> {
  return td.db
    .withStore(storeId, (tx) =>
      appendEvent(tx, {
        type: 'order.created',
        entityType: 'order',
        entityId: randomUUID(),
        entityVersion: 1,
        // The compile-time guard is bypassed on purpose: the runtime rule is under test.
        payload: JSON.parse(JSON.stringify(payload)),
      }),
    )
    .then(
      () => undefined,
      (error: unknown) => error,
    );
}

async function badEnvelope(store: string, patch: object): Promise<unknown> {
  return td.db
    .withStore(store, (tx) =>
      appendEvent(tx, { type: 'order.created', entityType: 'order', entityId: randomUUID(), entityVersion: 1, ...patch }),
    )
    .then(
      () => undefined,
      (error: unknown) => error,
    );
}

async function storedCount(): Promise<number> {
  const r = await td.admin.query<{ n: string }>('SELECT count(*) AS n FROM outbox_events');
  return Number(r.rows[0]?.n);
}

describe('EVT-2: events carry no personal data', () => {
  it('accepts ids, enum tokens, integers, booleans and arrays of ids', async () => {
    const id = await td.db.withStore(storeId, (tx) =>
      appendEvent(tx, {
        type: 'order.status_changed',
        entityType: 'order',
        entityId: randomUUID(),
        entityVersion: 3,
        payload: { customerId: randomUUID(), status: 'ready_for_pickup', total: 12500, paid: true, itemIds: [randomUUID()] },
      }),
    );
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await storedCount()).toBe(1);
  });

  it.each(['name', 'customerName', 'customer_name', 'phone', 'mobile', 'email', 'address', 'shippingAddress', 'note', 'message'])(
    'refuses a payload key that reads as personal data: %s',
    async (key) => {
      const before = await storedCount();
      const failure = await attempt({ [key]: randomUUID() });
      expect(isAppError(failure)).toBe(true);
      expect(failure).toMatchObject({ kind: 'invalid', code: 'events.payload_key_forbidden' });
      expect(await storedCount()).toBe(before);
    },
  );

  it.each([
    ['an Arabic name', 'محمد علي'],
    ['a name with a space', 'Mohammed Ali'],
    ['a capitalised name', 'Mohammed'],
    ['an email address', 'a@b.co'],
    ['an international phone number', '+966501234567'],
    ['a digits-only phone number', '966501234567'],
    ['a street address', '12 Palm street, Riyadh'],
    ['an over-long token', `a${'b'.repeat(80)}`],
  ])('refuses a value that is not an id or token: %s', async (_label, value) => {
    const before = await storedCount();
    const failure = await attempt({ ref: value });
    expect(failure).toMatchObject({ kind: 'invalid', code: 'events.payload_value_not_token' });
    expect(await storedCount()).toBe(before);
  });

  it('refuses nested objects, fractions, and arrays holding free text', async () => {
    expect(await attempt({ nested: { a: 'b' } })).toMatchObject({ code: 'events.payload_value_not_token' });
    expect(await attempt({ amount: 1.5 })).toMatchObject({ code: 'events.payload_value_not_token' });
    expect(await attempt({ refs: ['ok', 'Not OK'] })).toMatchObject({ code: 'events.payload_value_not_token' });
  });

  it('does not put the offending value in the error', async () => {
    const failure = await attempt({ ref: 'Mohammed Ali 0501234567' });
    expect(JSON.stringify(failure)).not.toContain('Mohammed');
    expect(isAppError(failure) ? JSON.stringify(failure.details) : '').not.toContain('0501234567');
  });

  it('refuses a malformed envelope', async () => {
    expect(await badEnvelope(storeId, { type: 'Order Created' })).toMatchObject({ code: 'events.type_invalid' });
    expect(await badEnvelope(storeId, { entityId: 'not-a-uuid' })).toMatchObject({ code: 'events.entity_invalid' });
    expect(await badEnvelope(storeId, { entityVersion: 0 })).toMatchObject({ code: 'events.entity_invalid' });
  });

  it('appendEvent only works inside withStore', async () => {
    const failure = await td.db.withStore(storeId, (tx) => Promise.resolve(tx)).then(async (tx) => {
      // The transaction object outlived withStore; calling outside it must be refused before any SQL.
      return appendEvent(tx, { type: 'order.created', entityType: 'order', entityId: randomUUID(), entityVersion: 1 }).then(
        () => undefined,
        (error: unknown) => error,
      );
    });
    expect(failure).toMatchObject({ kind: 'internal', code: 'events.outside_store' });
  });

  it('the table itself refuses a personal-data key, for a writer that skips appendEvent', async () => {
    await expect(
      td.db.withStore(storeId, (tx) =>
        sql`INSERT INTO outbox_events (store_id, id, type, entity_type, entity_id, entity_version, payload, created_at, next_attempt_at)
            VALUES (${storeId}, ${randomUUID()}, 'order.created', 'order', ${randomUUID()}, 1, ${JSON.stringify({ phone: 'x' })}::jsonb, now(), now())`.execute(tx),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('no stored payload value holds an email, a plus sign or a space', async () => {
    const r = await td.admin.query<{ n: string }>(
      `SELECT count(*) AS n FROM outbox_events e, jsonb_each_text(e.payload) AS kv WHERE kv.value ~ '[@+ ]'`,
    );
    expect(Number(r.rows[0]?.n)).toBe(0);
  });
});

// Every event type that has a stored schema (docs/design/events), the notifications module's included:
// no property reads as personal data, and no property can hold free text. A new event is covered
// the day its schema file is added; nobody has to remember to list it here.
describe('EVT-2: the stored schemas of every event', () => {
  const PROP = z.object({ type: z.union([z.string(), z.array(z.string())]).optional(), format: z.string().optional(), pattern: z.string().optional(), enum: z.array(z.unknown()).optional(), items: z.object({ format: z.string().optional(), pattern: z.string().optional() }).optional() });
  const SCHEMA = z.object({ properties: z.record(z.string(), PROP).optional() });
  const dir = fileURLToPath(new URL('../../docs/design/events/', import.meta.url));
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));

  it('there are schemas to check', () => {
    expect(files.length).toBeGreaterThanOrEqual(8);
  });

  it.each(files)('%s carries no phone, name, address or free text', (file) => {
    const schema = SCHEMA.parse(JSON.parse(readFileSync(join(dir, file), 'utf8')));
    for (const [key, def] of Object.entries(schema.properties ?? {})) {
      const words = key
        .replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w !== '');
      expect(
        words.filter((w) => FORBIDDEN_KEY_WORDS.includes(w)),
        `${file}: ${key} reads as personal data`,
      ).toEqual([]);
      const types = def.type === undefined ? [] : [def.type].flat();
      if (types.includes('string')) {
        const bounded = def.format === 'uuid' || def.pattern !== undefined || def.enum !== undefined;
        expect(bounded, `${file}: ${key} is a free string`).toBe(true);
      }
      if (types.includes('array')) expect(def.items?.format === 'uuid' || def.items?.pattern !== undefined, `${file}: ${key} holds free strings`).toBe(true);
    }
  });

  it('the consumers of the notifications module write nothing to the outbox', () => {
    // Mail and panel rows are the module's own tables; it appends no event, so it adds no payload to check.
    const sources = readdirSync(fileURLToPath(new URL('../../src/modules/notifications/application/', import.meta.url)));
    for (const file of sources) {
      expect(readFileSync(fileURLToPath(new URL(`../../src/modules/notifications/application/${file}`, import.meta.url)), 'utf8')).not.toMatch(/appendEvent|announce\(/u);
    }
  });
});
