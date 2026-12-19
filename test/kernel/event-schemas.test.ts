// PLT-4: every event written to the outbox matches the stored schema of its type
// and version, and an event with no schema fails (spec 15, 15.1). The schemas
// are the public contract: docs/design/events/<type>.v<n>.json.
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { appendEvent, FORBIDDEN_KEY_WORDS } from '../../src/kernel/events/index.ts';
import { loadEventSchemas, validateAgainstSchema } from '../../src/kernel/events/schemas.ts';
import { listFilesRecursive } from '../support/list-files.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const EVENTS_DIR = join(ROOT, 'docs/design/events');
const SHAPE = z.object({ properties: z.record(z.string(), z.unknown()).optional() });
const FIRST_EVENTS = [
  'store.created',
  'product.changed',
  'inventory.low',
  'order.created',
  'order.confirmed',
  'order.status_changed',
  'theme.published',
  'studio.job_finished',
];

describe('the stored schemas', () => {
  it('exist for the first events of the spec, as <type>.v<n>.json', async () => {
    const files = await readdir(EVENTS_DIR);
    for (const type of FIRST_EVENTS) expect(files, type).toContain(`${type}.v1.json`);
    for (const file of files) expect(file, file).toMatch(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+\.v[1-9][0-9]*\.json$/u);
  });

  it('are objects that name their type and version, and allow additions only', async () => {
    for (const file of await readdir(EVENTS_DIR)) {
      const schema: unknown = JSON.parse(await readFile(join(EVENTS_DIR, file), 'utf8'));
      const match = /^(.+)\.v([0-9]+)\.json$/u.exec(file);
      expect(schema, file).toMatchObject({ type: 'object', title: match?.[1], 'x-version': Number(match?.[2]) });
      expect(schema, file).not.toHaveProperty('additionalProperties', false);
    }
  });

  it('describe no property that reads as personal data', async () => {
    for (const file of await readdir(EVENTS_DIR)) {
      const schema = SHAPE.parse(JSON.parse(await readFile(join(EVENTS_DIR, file), 'utf8')));
      for (const key of Object.keys(schema.properties ?? {})) {
        const words = key.replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/u);
        expect(words.some((w) => FORBIDDEN_KEY_WORDS.includes(w)), `${file}: ${key}`).toBe(false);
      }
    }
  });

  it('cover every event type the source appends', async () => {
    const files = (await listFilesRecursive(join(ROOT, 'src'))).filter((f) => f.endsWith('.ts') && !f.includes('kernel/events'));
    const types = new Set<string>();
    for (const file of files) {
      const text = await readFile(file, 'utf8');
      if (!/kernel\/events/u.test(text)) continue;
      for (const match of text.matchAll(/appendEvent\([\s\S]{0,200}?type:\s*'([a-z_.]+)'/gu)) types.add(match[1] ?? '');
    }
    const registry = loadEventSchemas(EVENTS_DIR);
    for (const type of types) expect(registry.latestVersion(type), type).toBeDefined();
  });
});

describe('validateAgainstSchema', () => {
  const schema = {
    type: 'object',
    required: ['status'],
    properties: {
      status: { type: 'string', enum: ['open', 'closed'] },
      total: { type: 'integer', minimum: 0 },
      paid: { type: 'boolean' },
      itemIds: { type: 'array', items: { type: 'string', format: 'uuid' }, maxItems: 2 },
      note: { type: ['string', 'null'] },
    },
  };

  it('accepts what matches, and extra keys', () => {
    expect(validateAgainstSchema(schema, { status: 'open', total: 5, paid: true, itemIds: [randomUUID()], note: null, extra: 'x' })).toEqual([]);
  });

  it.each([
    ['a missing required key', {}, 'status'],
    ['a value outside the enum', { status: 'lost' }, 'status'],
    ['a string where an integer goes', { status: 'open', total: 'abc' }, 'total'],
    ['an integer below the minimum', { status: 'open', total: -1 }, 'total'],
    ['a boolean as a string', { status: 'open', paid: 'yes' }, 'paid'],
    ['an id that is not a uuid', { status: 'open', itemIds: ['nope'] }, 'itemIds'],
    ['too many items', { status: 'open', itemIds: [randomUUID(), randomUUID(), randomUUID()] }, 'itemIds'],
    ['a number for a nullable string', { status: 'open', note: 5 }, 'note'],
  ])('refuses %s, naming the key', (_name, value, key) => {
    const problems = validateAgainstSchema(schema, value);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join(' ')).toContain(key);
  });

  it('never repeats a value in a problem', () => {
    expect(validateAgainstSchema(schema, { status: 'SECRET-VALUE' }).join(' ')).not.toContain('SECRET-VALUE');
  });
});

describe('the registry', () => {
  it('picks the highest version of a type, and knows nothing of a type it has no file for', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'events-'));
    try {
      await writeFile(join(dir, 'a.thing.v1.json'), JSON.stringify({ type: 'object' }));
      await writeFile(join(dir, 'a.thing.v2.json'), JSON.stringify({ type: 'object', required: ['x'], properties: { x: { type: 'integer' } } }));
      const registry = loadEventSchemas(dir);
      expect(registry.latestVersion('a.thing')).toBe(2);
      expect(registry.latestVersion('b.thing')).toBeUndefined();
      expect(() => registry.check('a.thing', {})).toThrow(expect.objectContaining({ code: 'events.schema_mismatch' }));
      expect(() => registry.check('a.thing', { x: 1 })).not.toThrow();
      expect(() => registry.check('b.thing', {})).toThrow(expect.objectContaining({ code: 'events.schema_missing' }));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses to load a file that is not JSON or is not named for a type and version', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'events-'));
    try {
      await writeFile(join(dir, 'a.thing.v1.json'), '{ not json');
      expect(() => loadEventSchemas(dir)).toThrow(/a\.thing\.v1\.json/u);
      await rm(join(dir, 'a.thing.v1.json'));
      await writeFile(join(dir, 'oops.json'), '{}');
      expect(() => loadEventSchemas(dir)).toThrow(/oops\.json/u);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('appending an event', () => {
  let td: TestDatabase;
  let storeId: string;

  beforeAll(async () => {
    td = await createTestDatabase();
    storeId = await insertStore(td, 'schemas-a');
  });

  afterAll(async () => {
    await td.drop();
  });

  function append(type: string, payload?: Record<string, unknown>) {
    return td.db
      .withStore(storeId, (tx) =>
        appendEvent(tx, {
          type,
          entityType: 'order',
          entityId: randomUUID(),
          entityVersion: 1,
          ...(payload === undefined ? {} : { payload: JSON.parse(JSON.stringify(payload)) }),
        }),
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );
  }

  async function stored(): Promise<number> {
    const result = await td.admin.query<{ n: string }>('SELECT count(*) AS n FROM outbox_events');
    return Number(result.rows[0]?.n);
  }

  it('fails for a type that has no schema, and writes nothing', async () => {
    const before = await stored();
    expect(await append('order.teleported')).toMatchObject({ kind: 'invalid', code: 'events.schema_missing' });
    expect(await stored()).toBe(before);
  });

  it('fails for a payload that does not match its schema, and writes nothing', async () => {
    const before = await stored();
    expect(await append('studio.job_finished', {})).toMatchObject({ kind: 'invalid', code: 'events.schema_mismatch' });
    expect(await append('order.status_changed', { status: 7 })).toMatchObject({ code: 'events.schema_mismatch' });
    expect(await append('order.created', { total: 'abc' })).toMatchObject({ code: 'events.schema_mismatch' });
    expect(await append('theme.published', { versionId: 'not-a-uuid-at-all' })).toMatchObject({ code: 'events.schema_mismatch' });
    expect(await stored()).toBe(before);
  });

  it('keeps the personal-data rule first: a forbidden key is refused as before', async () => {
    expect(await append('order.created', { email: randomUUID() })).toMatchObject({ code: 'events.payload_key_forbidden' });
  });

  it('writes an event that matches', async () => {
    const before = await stored();
    expect(await append('order.status_changed', { status: 'ready_for_pickup', customerId: randomUUID(), total: 12500, paid: true })).toBeUndefined();
    expect(await append('order.created')).toBeUndefined();
    expect(await stored()).toBe(before + 2);
  });
});
