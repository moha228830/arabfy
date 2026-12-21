// The editor's two reads on the real database (spec 13.4, 11.4.1): the version an edit starts from (the newest
// version waiting to be published, else the published one) and the preview address of a version. Both go through
// the app role with row level security on, so another store's version is simply not there.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemClock } from '../../../src/kernel/clock.ts';
import { createPreviewTokens } from '../../../src/modules/themes/application/preview-token.ts';
import { createPostgresEditorHeads } from '../../../src/modules/themes/infra/postgres-editor-heads.ts';
import { createPostgresPreviewTokenStore } from '../../../src/modules/themes/infra/postgres-preview-tokens.ts';
import { createPostgresEditorPreviews } from '../../../src/modules/themes/infra/postgres-editor-previews.ts';
import { seedStore, seedVersion } from '../db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../../support/test-database.ts';
import { THEME } from './fixture.ts';

let td: TestDatabase;
beforeAll(async () => {
  td = await createTestDatabase();
});
afterAll(async () => {
  await td.drop();
});

const URLS = { scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test' } as const;

describe('the head an edit starts from', () => {
  it('is undefined for a store with no version at all', async () => {
    const store = await seedStore(td, 'empty-head');
    expect(await createPostgresEditorHeads(td.db).head(store.id)).toBeUndefined();
  });

  it('is the published version when nothing waits, with its files', async () => {
    const store = await seedStore(td, 'only-published');
    const published = await seedVersion(td, store.id, { final: 'published', files: THEME });
    const head = await createPostgresEditorHeads(td.db).head(store.id);
    expect(head).toMatchObject({ versionId: published, kind: 'published', publishedId: published });
    expect(head?.files['templates/index.json']).toBe(THEME['templates/index.json']);
  });

  it('is the newest passed version when one waits beside the published one, and not a failed or draft one', async () => {
    const store = await seedStore(td, 'waiting');
    const published = await seedVersion(td, store.id, { final: 'published', files: THEME });
    await seedVersion(td, store.id, { final: 'passed', files: { ...THEME, 'templates/404.json': '{"sections":{},"order":[]}' } });
    const newest = await seedVersion(td, store.id, { final: 'passed', files: THEME, parentId: published });
    await seedVersion(td, store.id, { final: 'failed', files: THEME });
    await seedVersion(td, store.id, { final: 'draft', files: THEME });
    const head = await createPostgresEditorHeads(td.db).head(store.id);
    expect(head).toMatchObject({ versionId: newest, kind: 'working', publishedId: published });
  });

  it("never reads another store's versions", async () => {
    const a = await seedStore(td, 'head-a');
    const b = await seedStore(td, 'head-b');
    await seedVersion(td, b.id, { final: 'published', files: THEME });
    expect(await createPostgresEditorHeads(td.db).head(a.id)).toBeUndefined();
  });
});

const previews = (): ReturnType<typeof createPostgresEditorPreviews> =>
  createPostgresEditorPreviews({ db: td.db, tokens: createPreviewTokens({ store: createPostgresPreviewTokenStore(td.db), clock: systemClock }), urls: URLS });

describe('the preview address', () => {
  it('is a token host under the stores domain, for a version of the store', async () => {
    const store = await seedStore(td, 'previewed');
    const version = await seedVersion(td, store.id, { final: 'passed', files: THEME });
    const address = await previews().open(store.id, version);
    expect(address?.origin).toMatch(/^https:\/\/[0-9a-f]{20}--previewed\.stores\.test$/u);
    expect(address?.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('is undefined for a version of another store or one that does not exist', async () => {
    const a = await seedStore(td, 'prev-a');
    const b = await seedStore(td, 'prev-b');
    const theirs = await seedVersion(td, b.id, { final: 'passed', files: THEME });
    expect(await previews().open(a.id, theirs)).toBeUndefined();
    expect(await previews().open(a.id, '99999999-9999-4999-8999-999999999999')).toBeUndefined();
  });
});
