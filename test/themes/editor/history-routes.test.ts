// The editor's history, restore and approval-window routes (spec 11.4.1; EDT-8): who may look and who may go back,
// what the history says of each version in facts (the words are the panel's), that a restore carries the base it
// was asked from and is refused while a build runs, and that a publish approves the AI's drafts only from the list
// the merchant was shown. The version rules themselves are the working draft's own tests (test/themes/working-draft.test.ts);
// here the port and the lists are recording doubles.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scopesOfGroups, type Actor } from '../../../src/kernel/actor.ts';
import { systemClock } from '../../../src/kernel/clock.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../../src/kernel/http/merge-messages.ts';
import type { DraftRestoreResult, EditorHead, EditorHistoryEntry, EditorSuggested, ThemeEditorDraftPort } from '../../../src/modules/themes/application/theme-editor/ports.ts';
import { createThemeEditor } from '../../../src/modules/themes/application/theme-editor/service.ts';
import { createUploadStage } from '../../../src/modules/themes/application/theme-editor/upload-stage.ts';
import { THEME_EDITOR_MESSAGES } from '../../../src/modules/themes/http/theme-editor-messages.ts';
import { themeEditorRoutes } from '../../../src/modules/themes/http/theme-editor-routes.ts';
import { ACCOUNT_A, ACCOUNT_B, STORE_A, actorOf, createFixture, type Fixture } from '../../support/http-fixture.ts';
import { THEME } from './fixture.ts';

const LIVE = '33333333-3333-4333-8333-333333333333';
const HEAD = '11111111-1111-4111-8111-111111111111';
const OLD = '44444444-4444-4444-8444-444444444444';
const P1 = '55555555-5555-4555-8555-555555555555';
const P2 = '66666666-6666-4666-8666-666666666666';

let fx: Fixture;
let busy = false;
let head: EditorHead;
let entries: EditorHistoryEntry[] = [];
let restoreAnswer: DraftRestoreResult;
let restores: { versionId: string; base: string }[] = [];
let suggested: EditorSuggested;
let approvals: { products: readonly string[]; pages: readonly string[] }[] = [];
let withFacts = true;

const port: ThemeEditorDraftPort = {
  saveDraft: () => Promise.resolve({ ok: false, reason: 'draft_moved' }),
  publish: (_actor, input) => Promise.resolve({ ok: true, versionId: input.versionId }),
  discard: () => Promise.resolve(),
  history: () => Promise.resolve(entries),
  restore: (_actor, input) => {
    restores.push(input);
    return Promise.resolve(restoreAnswer);
  },
};

const owner = (): Actor => actorOf('owner', ACCOUNT_A.id, STORE_A, ['read_themes', 'write_themes']);
const url = (tail: string): string => `/v1/stores/${STORE_A}/theme-editor${tail}`;
const asOwner = (): Record<string, string> => ({ authorization: `Bearer ${fx.join(ACCOUNT_A, owner())}` });
const get = (tail: string, headers = asOwner()) => fx.server.app.inject({ method: 'GET', url: url(tail), headers });
const post = (tail: string, payload: object, headers = asOwner()) => fx.server.app.inject({ method: 'POST', url: url(tail), headers, payload });

function entry(id: string, over: Partial<EditorHistoryEntry> & { source?: 'ai' | 'editor' | 'code' | 'starter' | 'restore'; actorKind?: 'owner' | 'staff' | 'ai_job' | 'system'; actorId?: string; summary?: string } = {}): EditorHistoryEntry {
  const { source = 'editor', actorKind = 'owner', actorId, summary, ...rest } = over;
  return { id, status: 'passed', createdAt: new Date('2026-12-20T10:00:00Z'), working: false, provenance: { source, actorKind, actorId, summary }, ...rest };
}

beforeEach(async () => {
  busy = false;
  restores = [];
  approvals = [];
  withFacts = true;
  head = { versionId: HEAD, kind: 'working', files: THEME, publishedId: LIVE };
  restoreAnswer = { ok: true, versionId: '77777777-7777-4777-8777-777777777777', status: 'passed', problems: [] };
  suggested = { products: [{ id: P1, titleAr: 'كوب', titleEn: 'Mug' }, { id: P2, titleAr: 'صحن', titleEn: 'Plate' }], pages: [{ handle: 'about', titleAr: 'من نحن', titleEn: 'About' }] };
  entries = [
    entry(HEAD, { working: true, actorId: ACCOUNT_A.id, summary: 'تعديل' }),
    entry(LIVE, { status: 'published', source: 'ai', actorKind: 'ai_job', actorId: 'job-1' }),
    entry(OLD, { status: 'superseded', source: 'editor', actorKind: 'staff', actorId: ACCOUNT_B.id }),
  ];
  const editor = createThemeEditor({
    heads: {
      head: () => Promise.resolve(head),
      version: (_store, id) => Promise.resolve({ files: id === LIVE ? THEME : { ...THEME, 'templates/404.json': JSON.stringify({ sections: { x: { type: 'hero', settings: {} } }, order: ['x'] }) }, binaries: id === LIVE ? {} : { 'assets/new.png': Uint8Array.from([1]) } }),
    },
    previews: { open: () => Promise.resolve(undefined) },
    jobs: { hasActiveJob: () => Promise.resolve(busy) },
    stage: createUploadStage({ clock: systemClock }),
    draft: port,
    suggestions: {
      list: () => Promise.resolve(suggested),
      approve: (_actor, input) => {
        approvals.push(input);
        return Promise.resolve({ products: input.products.length, pages: input.pages.length, failed: 0 });
      },
    },
    ...(withFacts ? { facts: { timeZone: () => Promise.resolve('Asia/Riyadh'), labels: (_store: string, ids: readonly string[]) => Promise.resolve(new Map(ids.map((id) => [id, `${id}@example.com`]))) } } : {}),
  });
  fx = await createFixture({ bare: true, extra: [themeEditorRoutes({ editor })], server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, THEME_EDITOR_MESSAGES)) } });
});
afterEach(async () => {
  await fx.server.close();
});

describe('the history', () => {
  it('says for each version how it came to be as facts, which is the working draft and which is live, in the store clock', async () => {
    const response = await get('/history');
    expect(response.statusCode).toBe(200);
    const body = response.json<{ timeZone: string; items: Record<string, unknown>[] }>();
    expect(body.timeZone).toBe('Asia/Riyadh');
    expect(body.items.map((i) => [i['id'], i['source'], i['mine'], i['working'], i['live']])).toEqual([
      [HEAD, 'editor', true, true, false],
      [LIVE, 'ai', false, false, true],
      [OLD, 'editor', false, false, false],
    ]);
    expect(body.items[0]).toMatchObject({ summary: 'تعديل', createdAt: '2026-12-20T10:00:00.000Z' });
  });

  it('gives a staff member\'s address to the owner and to nobody else', async () => {
    const asOwnerBody = (await get('/history')).json<{ items: { id: string; actorLabel: string | null }[] }>();
    expect(asOwnerBody.items.find((i) => i.id === OLD)?.actorLabel).toBe(`${ACCOUNT_B.id}@example.com`);
    expect(asOwnerBody.items.find((i) => i.id === LIVE)?.actorLabel).toBeNull();
    const staff = actorOf('staff', ACCOUNT_B.id, STORE_A, scopesOfGroups(['theme']));
    const seen = (await get('/history', { authorization: `Bearer ${fx.join(ACCOUNT_B, staff)}` })).json<{ items: { id: string; actorLabel: string | null }[] }>();
    expect(seen.items.every((i) => i.actorLabel === null)).toBe(true);
  });

  it('is open to a member who may read themes, and refused to one who may not', async () => {
    const catalog = actorOf('staff', ACCOUNT_B.id, STORE_A, scopesOfGroups(['catalog']));
    expect((await get('/history', { authorization: `Bearer ${fx.join(ACCOUNT_B, catalog)}` })).statusCode).toBe(403);
  });
});

describe('restoring', () => {
  it('hands the port the version and the base it was asked from, and answers the new draft', async () => {
    const response = await post('/restore', { versionId: OLD, base: HEAD });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ versionId: '77777777-7777-4777-8777-777777777777', status: 'passed' });
    expect(restores).toEqual([{ versionId: OLD, base: HEAD }]);
  });

  it('is refused with theme.draft_moved when the base is not the head, before the port is asked', async () => {
    const response = await post('/restore', { versionId: OLD, base: OLD });
    expect(response.statusCode).toBe(409);
    expect(response.json<{ code: string }>().code).toBe('theme.draft_moved');
    expect(restores).toEqual([]);
  });

  it('maps what the port refuses: a head that moved under the lock, and a version that is gone', async () => {
    restoreAnswer = { ok: false, reason: 'draft_moved' };
    expect((await post('/restore', { versionId: OLD, base: HEAD })).json<{ code: string }>().code).toBe('theme.draft_moved');
    restoreAnswer = { ok: false, reason: 'not_found' };
    const gone = await post('/restore', { versionId: OLD, base: HEAD });
    expect(gone.statusCode).toBe(404);
    expect(gone.json<{ code: string }>().code).toBe('theme_editor.version_not_found');
  });

  it('is refused while a build runs, with the reason, and the port is not asked', async () => {
    busy = true;
    const response = await post('/restore', { versionId: OLD, base: HEAD });
    expect(response.statusCode).toBe(409);
    expect(response.json<{ code: string }>().code).toBe('theme.editor_locked');
    expect(restores).toEqual([]);
  });

  it('needs the right to write themes and a body of exactly a version and a base', async () => {
    const reader = actorOf('staff', ACCOUNT_B.id, STORE_A, new Set(['read_themes']));
    expect((await post('/restore', { versionId: OLD, base: HEAD }, { authorization: `Bearer ${fx.join(ACCOUNT_B, reader)}` })).statusCode).toBe(403);
    expect((await post('/restore', { versionId: OLD })).statusCode).toBe(400);
    expect((await post('/restore', { versionId: OLD, base: HEAD, publish: true })).statusCode).toBe(400);
  });
});

describe('the approval window', () => {
  it('shows what publishing would change against the live version, and the AI drafts to approve with it', async () => {
    const response = await get('/changes');
    expect(response.statusCode).toBe(200);
    const body = response.json<{ versionId: string | null; summary: { changed: boolean; sections: { added: { id: string }[] }; images: { added: string[] } }; suggested: EditorSuggested }>();
    expect(body.versionId).toBe(HEAD);
    expect(body.summary.changed).toBe(true);
    expect(body.summary.sections.added.map((s) => s.id)).toEqual(['x']);
    expect(body.summary.images.added).toEqual(['assets/new.png']);
    expect(body.suggested.products.map((p) => p.id)).toEqual([P1, P2]);
    expect(body.suggested.pages.map((p) => p.handle)).toEqual(['about']);
  });

  it('says there is no draft, and still lists the suggestions, when nothing waits', async () => {
    head = { versionId: LIVE, kind: 'published', files: THEME, publishedId: LIVE };
    const body = (await get('/changes')).json<{ versionId: string | null; summary: { changed: boolean }; suggested: EditorSuggested }>();
    expect(body.versionId).toBeNull();
    expect(body.summary.changed).toBe(false);
    expect(body.suggested.products).toHaveLength(2);
  });

  it('publishes the design and approves exactly the drafts chosen from the list, counting what it could not', async () => {
    const response = await post('/publish', { versionId: HEAD, approve: { products: [P1, '88888888-8888-4888-8888-888888888888'], pages: ['about', 'ghost'] } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ versionId: HEAD, approved: { products: 1, pages: 1, failed: 2 } });
    expect(approvals).toEqual([{ products: [P1], pages: ['about'] }]);
  });

  it('approves nothing when nothing is chosen, and refuses a malformed choice', async () => {
    expect((await post('/publish', { versionId: HEAD })).json()).toMatchObject({ approved: { products: 0, pages: 0, failed: 0 } });
    expect((await post('/publish', { versionId: HEAD, approve: { products: ['not-an-id'], pages: [] } })).statusCode).toBe(400);
    expect(approvals).toEqual([]);
  });
});
