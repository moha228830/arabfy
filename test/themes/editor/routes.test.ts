// The theme editor's routes (spec 13.4, 11.4.1; THM-19; EDT-3, EDT-12): who may read, upload, save, publish and
// discard, what each refuses and how, and that a save carries the base it started from and the uploads it names.
// The version rules themselves (the base comparison under the lock, the gate, the head) are behind the draft port
// and are asked of the real one in test/themes/working-draft.test.ts; here the port is a recording double.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../../../src/kernel/actor.ts';
import { systemClock } from '../../../src/kernel/clock.ts';
import { scopesOfGroups } from '../../../src/kernel/actor.ts';
import { PLATFORM_ADMIN_STORE_SCOPES } from '../../../src/kernel/permissions.ts';
import type { DraftPublishResult, DraftSaveInput, DraftSaveResult, EditorHead, ThemeEditorDraftPort } from '../../../src/modules/themes/application/theme-editor/ports.ts';
import { createThemeEditor } from '../../../src/modules/themes/application/theme-editor/service.ts';
import { createUploadStage } from '../../../src/modules/themes/application/theme-editor/upload-stage.ts';
import { installMediaBody } from '../../../src/modules/media/http/body.ts';
import { themeEditorRoutes } from '../../../src/modules/themes/http/theme-editor-routes.ts';
import { THEME_EDITOR_MESSAGES } from '../../../src/modules/themes/http/theme-editor-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../../src/kernel/http/merge-messages.ts';
import { ACCOUNT_A, ACCOUNT_B, ADMIN, STORE_A, STORE_B, actorOf, createFixture, type Fixture } from '../../support/http-fixture.ts';
import { THEME } from './fixture.ts';

const HEAD_ID = '11111111-1111-4111-8111-111111111111';
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4, 0, 0, 0, 3, 8, 6, 0, 0, 0]);

let fx: Fixture;
let head: EditorHead | undefined;
let busy = false;
let saves: DraftSaveInput[] = [];
let publishes: string[] = [];
let discards = 0;
let saveAnswer: DraftSaveResult;
let publishAnswer: DraftPublishResult;
let withPort = true;

const port: ThemeEditorDraftPort = {
  saveDraft: (_actor, input) => {
    saves.push(input);
    return Promise.resolve(saveAnswer);
  },
  publish: (_actor, input) => {
    publishes.push(input.versionId);
    return Promise.resolve(publishAnswer);
  },
  discard: () => {
    discards += 1;
    return Promise.resolve();
  },
  history: () => Promise.resolve([]),
  restore: () => Promise.resolve({ ok: false, reason: 'not_found' }),
};

async function start(): Promise<Fixture> {
  const editor = createThemeEditor({
    heads: { head: () => Promise.resolve(head) },
    previews: { open: (_store, version) => Promise.resolve(version === HEAD_ID || version.startsWith('2') ? { origin: `https://abcdef0123456789abcd--shop.stores.test`, expiresAt: new Date('2030-01-01T00:00:00Z') } : undefined) },
    jobs: { hasActiveJob: () => Promise.resolve(busy) },
    stage: createUploadStage({ clock: systemClock }),
    ...(withPort ? { draft: port } : {}),
  });
  return createFixture({
    bare: true,
    extra: [themeEditorRoutes({ editor })],
    prepare: installMediaBody,
    server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, THEME_EDITOR_MESSAGES)) },
  });
}

const owner = (): Actor => actorOf('owner', ACCOUNT_A.id, STORE_A, ['read_themes', 'write_themes']);
function tokenFor(actor: Actor): string {
  return fx.join(ACCOUNT_A, actor);
}
const url = (tail = ''): string => `/v1/stores/${STORE_A}/theme-editor${tail}`;

const upload = (bytes: Uint8Array | string, type = 'image/png', name = 'hero.png') =>
  fx.server.app.inject({ method: 'POST', url: url('/uploads'), headers: { authorization: `Bearer ${tokenFor(owner())}`, 'content-type': type, 'x-filename': encodeURIComponent(name) }, payload: Buffer.from(bytes) });

const put = (payload: unknown, actor: Actor = owner()) =>
  fx.server.app.inject({ method: 'PUT', url: url('/draft'), headers: { authorization: `Bearer ${tokenFor(actor)}`, 'content-type': 'application/json' }, payload: JSON.stringify(payload) });

const call = (tail: string, payload?: object, method: 'POST' | 'DELETE' = 'POST') =>
  fx.server.app.inject({ method, url: url(tail), headers: { authorization: `Bearer ${tokenFor(owner())}` }, ...(payload === undefined ? {} : { payload }) });

beforeEach(async () => {
  head = { versionId: HEAD_ID, kind: 'working', files: THEME, publishedId: '33333333-3333-4333-8333-333333333333' };
  busy = false;
  saves = [];
  publishes = [];
  discards = 0;
  withPort = true;
  saveAnswer = { ok: true, versionId: '22222222-2222-4222-8222-222222222222', status: 'passed', problems: [] };
  publishAnswer = { ok: true, versionId: HEAD_ID };
  fx = await start();
});
afterEach(async () => {
  await fx.server.close();
});

describe('reading', () => {
  it('answers the head the editor starts from, its pages and settings, and whether a build locks it', async () => {
    const token = tokenFor(owner());
    const response = await fx.server.app.inject({ method: 'GET', url: url(), headers: { authorization: `Bearer ${token}` } });
    expect(response.statusCode).toBe(200);
    const body = response.json<{ base: { versionId: string; kind: string }; locked: boolean; canSave: boolean; view: { pages: { template: string }[]; theme: { groups: unknown[] } } }>();
    expect(body.base).toMatchObject({ versionId: HEAD_ID, kind: 'working' });
    expect(body.locked).toBe(false);
    expect(body.canSave).toBe(true);
    expect(body.view.pages.map((p) => p.template)).toContain('index');
    expect(body.view.theme.groups).toHaveLength(3);
  });

  it('says locked while a build job runs, and does not offer saving without the working-draft port', async () => {
    busy = true;
    await fx.server.close();
    withPort = false;
    fx = await start();
    const response = await fx.server.app.inject({ method: 'GET', url: url(), headers: { authorization: `Bearer ${tokenFor(owner())}` } });
    expect(response.json<{ locked: boolean; canSave: boolean }>()).toMatchObject({ locked: true, canSave: false });
  });

  it('is 404 for a store with no theme version, and 403 for a member without the right to read themes', async () => {
    head = undefined;
    const empty = await fx.server.app.inject({ method: 'GET', url: url(), headers: { authorization: `Bearer ${tokenFor(owner())}` } });
    expect(empty.statusCode).toBe(404);
    expect(empty.json<{ code: string }>().code).toBe('theme_editor.no_theme');
    const catalog = actorOf('staff', ACCOUNT_B.id, STORE_A, scopesOfGroups(['catalog']));
    const denied = await fx.server.app.inject({ method: 'GET', url: url(), headers: { authorization: `Bearer ${fx.join(ACCOUNT_B, catalog)}` } });
    expect(denied.statusCode).toBe(403);
  });

  it('lets a platform admin read and never write', async () => {
    const admin = actorOf('platform_admin', ADMIN.id, STORE_A, PLATFORM_ADMIN_STORE_SCOPES);
    const token = fx.join(ADMIN, admin);
    expect((await fx.server.app.inject({ method: 'GET', url: url(), headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(200);
    const attempt = await fx.server.app.inject({ method: 'PUT', url: url('/draft'), headers: { authorization: `Bearer ${token}` }, payload: { base: HEAD_ID, edit: {} } });
    expect(attempt.statusCode).toBe(403);
    expect(saves).toHaveLength(0);
  });

  it('answers another store as absent', async () => {
    const other = actorOf('owner', ACCOUNT_B.id, STORE_B, new Set(['read_themes', 'write_themes']));
    const response = await fx.server.app.inject({ method: 'GET', url: url(), headers: { authorization: `Bearer ${fx.join(ACCOUNT_B, other)}` } });
    expect(response.statusCode).toBe(404);
  });
});

describe('uploading a picture', () => {
  it('keeps a png and says its path, size and how it will be called', async () => {
    const response = await upload(PNG);
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ path: expect.stringMatching(/^assets\/hero-[0-9a-f]{8}\.png$/u), width: 4, height: 3 });
  });

  it('decides by the bytes: an svg named png, a gif and an empty file are refused with their reasons', async () => {
    const svg = await upload('<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect(svg.statusCode).toBe(400);
    expect(svg.json<{ code: string }>().code).toBe('theme_editor.image_type');
    expect((await upload('GIF89a......', 'application/octet-stream', 'a.gif')).json<{ code: string }>().code).toBe('theme_editor.image_type');
    expect((await upload('')).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('refuses a picture over 2 MiB', async () => {
    const big = new Uint8Array(2 * 1024 * 1024 + 1);
    big.set(PNG);
    const response = await upload(big);
    expect(response.statusCode).toBe(400);
    expect(response.json<{ code: string }>().code).toBe('theme_editor.image_too_large');
  });

  it('needs the right to write themes', async () => {
    const reader = actorOf('staff', ACCOUNT_B.id, STORE_A, new Set(['read_themes']));
    const response = await fx.server.app.inject({ method: 'POST', url: url('/uploads'), headers: { authorization: `Bearer ${fx.join(ACCOUNT_B, reader)}`, 'content-type': 'image/png', 'x-filename': 'a.png' }, payload: Buffer.from(PNG) });
    expect(response.statusCode).toBe(403);
  });
});

describe('saving a draft', () => {
  const edit = { pages: [{ template: 'index', sections: [{ id: 'hero', type: 'hero', settings: { heading: 'New' } }] }] };
  it('hands the port the base, the checked edit and nothing else, and answers the verdict', async () => {
    const response = await put({ base: HEAD_ID, edit });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ versionId: '22222222-2222-4222-8222-222222222222', status: 'passed', problems: [] });
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ storeId: STORE_A, base: HEAD_ID, uploads: {} });
    expect(fx.audit.entries.some((e) => e.action === 'PUT /v1/stores/:storeId/theme-editor/draft' && e.outcome === 'ok')).toBe(true);
  });

  it('says in plain words when the gate refused, and the version is still reported', async () => {
    saveAnswer = { ok: true, versionId: '22222222-2222-4222-8222-222222222222', status: 'failed', problems: [{ code: 'b6.render', file: 'sections/hero.liquid', message: { ar: 'فشل العرض', en: 'The page failed to render' } }] };
    const response = await put({ base: HEAD_ID, edit });
    expect(response.statusCode).toBe(200);
    expect(response.json<{ status: string; problems: { message: { en: string } }[] }>()).toMatchObject({ status: 'failed', problems: [{ message: { en: 'The page failed to render' } }] });
  });

  it('refuses an edit the theme does not allow before the port is asked, naming where', async () => {
    const response = await put({ base: HEAD_ID, edit: { pages: [{ template: 'index', sections: [{ id: 'x', type: 'ghost', settings: {} }] }] } });
    expect(response.statusCode).toBe(400);
    expect(response.json<{ code: string; details: { problems: { code: string; path: string }[] } }>()).toMatchObject({ code: 'theme_editor.edit_invalid', details: { problems: [{ code: 'section_type_unknown', path: 'pages.index.x' }] } });
    expect(saves).toHaveLength(0);
  });

  it('refuses a body that is not shaped like an edit, and unknown keys', async () => {
    expect((await put({ base: 'not-an-id', edit })).statusCode).toBe(400);
    expect((await put({ base: HEAD_ID, edit: { files: { 'layout/theme.liquid': 'x' } } })).statusCode).toBe(400);
    expect((await put({ base: HEAD_ID })).statusCode).toBe(400);
    expect(saves).toHaveLength(0);
  });

  it('carries the pictures an edit names, from what was uploaded, and refuses a name never uploaded', async () => {
    const sent = await fx.server.app.inject({ method: 'POST', url: url('/uploads'), headers: { authorization: `Bearer ${tokenFor(owner())}`, 'content-type': 'image/png', 'x-filename': 'hero.png' }, payload: Buffer.from(PNG) });
    const { path } = sent.json<{ path: string }>();
    const withImage = { theme: { logo: { asset: path, alt: 'Logo' } } };
    expect((await put({ base: HEAD_ID, edit: withImage })).statusCode).toBe(200);
    expect(Object.keys(saves[0]?.uploads ?? {})).toEqual([path]);
    expect(saves[0]?.uploads[path]).toEqual(PNG);
    const unknown = await put({ base: HEAD_ID, edit: { theme: { logo: { asset: 'assets/never-aaaaaaaa.png' } } } });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json<{ details: { problems: { code: string }[] } }>().details.problems[0]?.code).toBe('asset_unknown');
  });

  it('is refused with theme.draft_moved when the head moved, and the editor is told to reload', async () => {
    saveAnswer = { ok: false, reason: 'draft_moved' };
    const response = await put({ base: HEAD_ID, edit });
    expect(response.statusCode).toBe(409);
    expect(response.json<{ code: string }>().code).toBe('theme.draft_moved');
  });

  it('is read-only while a build job runs (THM-19): refused before the port, and the reason is said', async () => {
    busy = true;
    const response = await put({ base: HEAD_ID, edit });
    expect(response.statusCode).toBe(409);
    expect(response.json<{ code: string }>().code).toBe('theme.editor_locked');
    expect(saves).toHaveLength(0);
    const published = await fx.server.app.inject({ method: 'POST', url: url('/publish'), headers: { authorization: `Bearer ${tokenFor(owner())}` }, payload: { versionId: HEAD_ID } });
    expect(published.statusCode).toBe(409);
    expect(publishes).toHaveLength(0);
  });

  it('is unavailable (503) where no working-draft port is plugged in', async () => {
    await fx.server.close();
    withPort = false;
    fx = await start();
    const response = await put({ base: HEAD_ID, edit });
    expect(response.statusCode).toBe(503);
    expect(response.json<{ code: string }>().code).toBe('theme_editor.unavailable');
  });

  it('is refused to a member who may only read themes', async () => {
    const reader = actorOf('staff', ACCOUNT_B.id, STORE_A, new Set(['read_themes']));
    expect((await put({ base: HEAD_ID, edit }, reader)).statusCode).toBe(403);
  });
});

describe('publishing, discarding and previewing', () => {
  it('publishes the version named, and maps what the port refuses', async () => {
    expect((await call('/publish', { versionId: HEAD_ID })).json()).toEqual({ versionId: HEAD_ID, approved: { products: 0, pages: 0, failed: 0 } });
    publishAnswer = { ok: false, reason: 'draft_moved' };
    expect((await call('/publish', { versionId: HEAD_ID })).json<{ code: string }>().code).toBe('theme.draft_moved');
    publishAnswer = { ok: false, reason: 'nothing_to_publish' };
    expect((await call('/publish', { versionId: HEAD_ID })).json<{ code: string }>().code).toBe('theme.nothing_to_publish');
    publishAnswer = { ok: false, reason: 'recheck_failed', problems: [{ code: 'b6.render', file: undefined, message: { ar: 'س', en: 'x' } }] };
    const failed = await call('/publish', { versionId: HEAD_ID });
    expect(failed.statusCode).toBe(422);
    expect(failed.json<{ code: string; details: { problems: unknown[] } }>()).toMatchObject({ code: 'theme.recheck_failed', details: { problems: [{ code: 'b6.render' }] } });
  });

  it('discards the working draft', async () => {
    expect((await call('/draft', undefined, 'DELETE')).statusCode).toBe(204);
    expect(discards).toBe(1);
  });

  it('opens a preview address for a version of this store, and 404 for one that is not', async () => {
    const ok = await call('/preview', { versionId: HEAD_ID });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ origin: expect.stringMatching(/^https:\/\/[0-9a-f]{20}--shop\./u) });
    expect((await call('/preview', { versionId: '99999999-9999-4999-8999-999999999999' })).statusCode).toBe(404);
  });
});
