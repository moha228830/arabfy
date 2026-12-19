// /api/projects*: a project is a store. The list and the menus' actions in the
// shape the page reads (UI-5), nobel's sentences, and the rule that what is not
// the caller's answers «no such project» like what is not there (TEN-4/TEN-5:
// these routes carry an id and are not store routes, so this file is the test
// that asks each of them from another account).
//
// Routes asked from another account below:
//   POST /api/projects/:id/open
//   POST /api/projects/:id/rename
//   POST /api/projects/:id/star
//   DELETE /api/projects/:id/delete
//   GET /api/projects/:id/slug
//   POST /api/projects/:id/slug
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { ACCOUNT_A, ACCOUNT_B } from '../support/http-fixture.ts';
import { createRig, errorOf, field, objectsOf, URLS, type Rig } from './kit.ts';
import { missingReads, recorded, shapeProblems } from './shapes.ts';

let rig: Rig;
beforeAll(async () => {
  rig = await createRig();
});
afterAll(async () => {
  await rig.close();
});

const NOT_FOUND = 'لا مشروع بهذا المعرّف';

describe('GET /api/projects', () => {
  it('lists the caller’s stores as projects, in nobel’s shape', async () => {
    rig.fakes.rows.clear();
    const mine = rig.fakes.addStore(ACCOUNT_A.id, { name: 'متجري', subdomain: 'mine-shop' });
    rig.fakes.addStore(ACCOUNT_B.id, { name: 'متجر غيري' });
    const reply = await rig.request('GET', '/api/projects');
    expect(reply.status).toBe(200);
    const projects = objectsOf(reply.body, 'projects');
    expect(projects).toHaveLength(1);
    expect(shapeProblems(reply.body, recorded('/api/projects'))).toEqual([]);
    expect(missingReads(projects[0], ['projectId', 'name', 'stateLabel', 'lastActiveAt', 'starred'])).toEqual([]);
    expect(projects[0]).toMatchObject({ projectId: mine.id, name: 'متجري', slug: 'mine-shop', starred: false });
  });

  it('names nobel’s default stack on every project: the card draws its glyph from it (UI-4)', async () => {
    rig.fakes.rows.clear();
    rig.fakes.addStore(ACCOUNT_A.id, { subdomain: 'glyph-shop' });
    const reply = await rig.request('GET', '/api/projects');
    expect(objectsOf(reply.body, 'projects')[0]).toMatchObject({ stackId: 'next-sqlite' });
  });

  it('says a store waiting for review is not built yet, and an approved one is built and live', async () => {
    rig.fakes.rows.clear();
    rig.fakes.addStore(ACCOUNT_A.id, { status: 'pending_review', subdomain: 'waiting' });
    rig.fakes.addStore(ACCOUNT_A.id, { status: 'active', subdomain: 'liveshop' });
    rig.fakes.addStore(ACCOUNT_A.id, { status: 'suspended', subdomain: 'stopped' });
    rig.fakes.addStore(ACCOUNT_A.id, { status: 'closed', subdomain: 'gone-shop' });
    const reply = await rig.request('GET', '/api/projects');
    const projects = objectsOf(reply.body, 'projects');
    const by = Object.fromEntries(projects.map((p) => [String(p['slug']), p]));
    expect(by['waiting']).toMatchObject({ state: 'new', stateLabel: 'لم يُبنَ بعد' });
    expect(by['waiting']).not.toHaveProperty('liveUrl');
    expect(by['liveshop']).toMatchObject({ state: 'running', stateLabel: 'مبنيّ', liveUrl: `https://liveshop.${URLS.storesDomain}` });
    expect(by['stopped']).toMatchObject({ state: 'paused', stateLabel: 'موقوف مؤقّتًا' });
    // The page files an `archived` project away from the list (loadProjects).
    expect(by['gone-shop']).toMatchObject({ state: 'archived', stateLabel: 'مؤرشف' });
  });

  it('never claims a publish time or a hosting plan: it knows neither', async () => {
    const reply = await rig.request('GET', '/api/projects');
    for (const project of objectsOf(reply.body, 'projects')) {
      expect(project).not.toHaveProperty('publishedAt');
      expect(project).not.toHaveProperty('standing');
    }
  });

  it('needs a session', async () => {
    const reply = await rig.request('GET', '/api/projects', { token: null });
    expect([reply.status, typeof errorOf(reply)]).toEqual([401, 'string']);
  });
});

describe('POST /api/projects', () => {
  it('makes a store from the name and answers 201 with the project', async () => {
    const reply = await rig.request('POST', '/api/projects', { body: { name: '  عطور الورد  ', intake: { kind: 'store', lane: 'dsh-fast', brief: 'متجر عطور' } } });
    expect(reply.status).toBe(201);
    const project = field(reply.body, 'project');
    expect(project).toMatchObject({ name: 'عطور الورد' });
    expect(missingReads(project, ['projectId', 'name'])).toEqual([]);
    expect(rig.fakes.calls.findLast((call) => call.name === 'createStore')?.args[1]).toEqual({ name: 'عطور الورد', currency: 'SAR' });
  });

  it('writes the store in the language the intake chose, and only then', async () => {
    await rig.request('POST', '/api/projects', { body: { name: 'Roses', intake: { language: 'en' } } });
    expect(rig.fakes.calls.findLast((call) => call.name === 'createStore')?.args[1]).toEqual({ name: 'Roses', currency: 'SAR', locale: 'en' });
    await rig.request('POST', '/api/projects', { body: { name: 'Roses', intake: { language: 'auto' } } });
    expect(rig.fakes.calls.findLast((call) => call.name === 'createStore')?.args[1]).toEqual({ name: 'Roses', currency: 'SAR' });
  });

  it('refuses an empty name before asking the use case', async () => {
    const before = rig.fakes.calls.length;
    const reply = await rig.request('POST', '/api/projects', { body: { name: '   ' } });
    expect([reply.status, errorOf(reply)]).toEqual([400, 'الاسم فارغ']);
    expect(rig.fakes.calls.length).toBe(before);
  });

  it('says a name is too long in nobel words', async () => {
    rig.fakes.failNext('createStore', new AppError('invalid', 'store.name_invalid'));
    const reply = await rig.request('POST', '/api/projects', { body: { name: 'x'.repeat(200) } });
    expect([reply.status, errorOf(reply)]).toEqual([400, 'الاسم طويل']);
  });
});

describe('POST /api/projects/:id/open', () => {
  it('answers the project', async () => {
    const mine = rig.fakes.addStore(ACCOUNT_A.id, { name: 'للفتح' });
    const reply = await rig.request('POST', `/api/projects/${mine.id}/open`);
    expect(reply.status).toBe(200);
    expect(field(reply.body, 'project')).toMatchObject({ projectId: mine.id, name: 'للفتح' });
  });

  it('answers «no such project» for another account’s project, an unknown id and a word that is not an id', async () => {
    const theirs = rig.fakes.addStore(ACCOUNT_B.id);
    for (const id of [theirs.id, randomUUID(), 'p_14196f48', '%00']) {
      const reply = await rig.request('POST', `/api/projects/${id}/open`);
      expect([id, reply.status, errorOf(reply)]).toEqual([id, 404, NOT_FOUND]);
    }
  });
});

describe('POST /api/projects/:id/rename', () => {
  it('renames and answers the project', async () => {
    const mine = rig.fakes.addStore(ACCOUNT_A.id, { name: 'قبل' });
    const reply = await rig.request('POST', `/api/projects/${mine.id}/rename`, { body: { name: ' بعد ' } });
    expect(reply.status).toBe(200);
    expect(field(reply.body, 'project')).toMatchObject({ name: 'بعد' });
    expect(rig.fakes.calls.findLast((call) => call.name === 'renameStore')?.args[1]).toEqual({ name: 'بعد' });
  });

  it('refuses an empty name and a name too long, in nobel words', async () => {
    const mine = rig.fakes.addStore(ACCOUNT_A.id);
    const empty = await rig.request('POST', `/api/projects/${mine.id}/rename`, { body: { name: ' ' } });
    expect([empty.status, errorOf(empty)]).toEqual([400, 'الاسم فارغ']);
    rig.fakes.failNext('renameStore', new AppError('invalid', 'store.name_invalid'));
    const long = await rig.request('POST', `/api/projects/${mine.id}/rename`, { body: { name: 'y'.repeat(300) } });
    expect([long.status, errorOf(long)]).toEqual([400, 'الاسم طويل']);
  });

  it('does not touch another account’s project', async () => {
    const theirs = rig.fakes.addStore(ACCOUNT_B.id, { name: 'لغيري' });
    const reply = await rig.request('POST', `/api/projects/${theirs.id}/rename`, { body: { name: 'مسروق' } });
    expect([reply.status, errorOf(reply)]).toEqual([404, NOT_FOUND]);
    expect(rig.fakes.rows.get(theirs.id)?.summary.name).toBe('لغيري');
  });

  it('answers a staff member 403: only the owner renames', async () => {
    const shared = rig.fakes.addStore(ACCOUNT_A.id, {}, 'staff');
    const reply = await rig.request('POST', `/api/projects/${shared.id}/rename`, { body: { name: 'x' } });
    expect([reply.status, errorOf(reply)]).toEqual([403, 'هذا الإجراء لصاحب المشروع وحده']);
  });
});

describe('POST /api/projects/:id/star', () => {
  it('stars and unstars; only `true` stars', async () => {
    const mine = rig.fakes.addStore(ACCOUNT_A.id);
    const on = await rig.request('POST', `/api/projects/${mine.id}/star`, { body: { starred: true } });
    expect(field(on.body, 'project')).toMatchObject({ starred: true });
    const off = await rig.request('POST', `/api/projects/${mine.id}/star`, { body: { starred: 'yes' } });
    expect(field(off.body, 'project')).toMatchObject({ starred: false });
  });

  it('does not touch another account’s project', async () => {
    const theirs = rig.fakes.addStore(ACCOUNT_B.id);
    const reply = await rig.request('POST', `/api/projects/${theirs.id}/star`, { body: { starred: true } });
    expect([reply.status, errorOf(reply)]).toEqual([404, NOT_FOUND]);
  });
});

describe('DELETE /api/projects/:id/delete', () => {
  it('closes the store and says it is deleted', async () => {
    const mine = rig.fakes.addStore(ACCOUNT_A.id);
    const reply = await rig.request('DELETE', `/api/projects/${mine.id}/delete`);
    expect([reply.status, reply.body]).toEqual([200, { deleted: true }]);
    expect(rig.fakes.rows.get(mine.id)?.summary.status).toBe('closed');
  });

  it('does not touch another account’s project', async () => {
    const theirs = rig.fakes.addStore(ACCOUNT_B.id);
    const reply = await rig.request('DELETE', `/api/projects/${theirs.id}/delete`);
    expect([reply.status, errorOf(reply)]).toEqual([404, NOT_FOUND]);
    expect(rig.fakes.rows.get(theirs.id)?.summary.status).toBe('pending_review');
  });
});

describe('GET /api/projects/:id/slug', () => {
  it('proposes the current address as the one that is already the store’s', async () => {
    const mine = rig.fakes.addStore(ACCOUNT_A.id, { subdomain: 'maison-aroma' });
    const reply = await rig.request('GET', `/api/projects/${mine.id}/slug`);
    expect(reply.status).toBe(200);
    expect(shapeProblems(reply.body, recorded('/api/projects/:id/slug'))).toEqual([]);
    expect(reply.body).toEqual({ available: true, slug: 'maison-aroma', mine: true, url: `https://maison-aroma.${URLS.storesDomain}` });
  });

  it('answers a well-formed other name as available, with the address it would have', async () => {
    const mine = rig.fakes.addStore(ACCOUNT_A.id, { subdomain: 'old-name' });
    const reply = await rig.request('GET', `/api/projects/${mine.id}/slug?name=New-Name`);
    expect(reply.body).toEqual({ available: true, slug: 'new-name', url: `https://new-name.${URLS.storesDomain}` });
  });

  it.each([
    ['', 'اكتب اسمًا للعنوان'],
    ['ab', 'الاسم قصير — 3 أحرف على الأقلّ'],
    ['a'.repeat(41), 'الاسم طويل — 40 حرفًا على الأكثر'],
    ['bad name', 'حروف إنجليزيّة صغيرة وأرقام وشرطة فقط'],
    ['-edge', 'لا يبدأ الاسم بشرطة ولا ينتهي بها'],
    ['a--b', 'هذا الشكل محجوز تقنيًّا — غيّر موضع الشرطتين'],
    ['admin', 'هذا الاسم محجوز — اختر غيره'],
  ])('refuses %j with nobel words and available: false', async (name, message) => {
    const mine = rig.fakes.addStore(ACCOUNT_A.id, { subdomain: 'old-name' });
    const reply = await rig.request('GET', `/api/projects/${mine.id}/slug?name=${encodeURIComponent(name)}`);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ available: false, message });
  });

  it('does not answer for another account’s project', async () => {
    const theirs = rig.fakes.addStore(ACCOUNT_B.id);
    const reply = await rig.request('GET', `/api/projects/${theirs.id}/slug`);
    expect([reply.status, errorOf(reply)]).toEqual([404, NOT_FOUND]);
  });
});

describe('POST /api/projects/:id/slug', () => {
  it('claims the address and answers the project with its live address', async () => {
    const mine = rig.fakes.addStore(ACCOUNT_A.id, { subdomain: 'old-name' });
    const reply = await rig.request('POST', `/api/projects/${mine.id}/slug`, { body: { name: ' New-Name ' } });
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ project: { slug: 'new-name' }, liveUrl: `https://new-name.${URLS.storesDomain}` });
    expect(rig.fakes.calls.findLast((call) => call.name === 'changeSubdomain')?.args[1]).toEqual({ subdomain: 'new-name' });
  });

  it('asks for a name when none is a string', async () => {
    const mine = rig.fakes.addStore(ACCOUNT_A.id);
    const reply = await rig.request('POST', `/api/projects/${mine.id}/slug`, { body: { name: 5 } });
    expect([reply.status, errorOf(reply)]).toEqual([400, 'اكتب اسمًا للعنوان']);
  });

  it.each([
    ['store.subdomain_taken', 'هذا الاسم محجوز — اختر غيره'],
    ['store.subdomain_held', 'هذا الاسم محجوز — اختر غيره'],
    ['store.subdomain_reserved', 'هذا الاسم محجوز — اختر غيره'],
    ['store.subdomain_characters', 'حروف إنجليزيّة صغيرة وأرقام وشرطة فقط'],
  ])('answers %s with 400 and nobel words', async (code, message) => {
    const mine = rig.fakes.addStore(ACCOUNT_A.id);
    rig.fakes.failNext('changeSubdomain', new AppError(code.endsWith('taken') || code.endsWith('held') ? 'conflict' : 'invalid', code));
    const reply = await rig.request('POST', `/api/projects/${mine.id}/slug`, { body: { name: 'whatever' } });
    expect([reply.status, errorOf(reply)]).toEqual([400, message]);
  });

  it('does not touch another account’s project', async () => {
    const theirs = rig.fakes.addStore(ACCOUNT_B.id, { subdomain: 'theirs-only' });
    const reply = await rig.request('POST', `/api/projects/${theirs.id}/slug`, { body: { name: 'stolen' } });
    expect([reply.status, errorOf(reply)]).toEqual([404, NOT_FOUND]);
    expect(rig.fakes.rows.get(theirs.id)?.summary.subdomain).toBe('theirs-only');
  });
});
