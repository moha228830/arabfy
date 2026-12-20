// The composition in src/studio-uploads.ts (spec 12.1, 12.5): a PDF and a Word file attached
// through the shelf are, for the job they were given to, readable through read_upload as text
// the real extraction workshop (no network) produced, and for nobody else.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createStudioUploads } from '../../src/studio-uploads.ts';
import type { JobTokenClaims } from '../../src/modules/studio/domain/usage.ts';
import { ACCOUNT_ID, addStore, createHarness, startJob, type Harness } from './jobs-kit.ts';
import { docxOf, extractRig, readMenuPdf } from './extract-kit.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let h: Harness;
const rig = extractRig('uploads');
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await rig.sweep();
  await h.td.drop();
});

describe('createStudioUploads', () => {
  it('lets a job read a PDF and a Word file as text from the workshop, and no other job or store', async () => {
    const uploads = createStudioUploads({ db: h.td.db, clock: h.clock, runner: rig.runner });
    const store = await addStore(h);
    const other = await addStore(h);
    const pdf = await uploads.attachments.add(store, ACCOUNT_ID, 'menu.pdf', readMenuPdf());
    const docx = await uploads.attachments.add(store, ACCOUNT_ID, 'menu.docx', docxOf([{ heading: 1, text: 'قائمة الطعام' }, { text: 'أسعارنا بالريال' }]));
    if (!pdf.ok || !docx.ok) throw new Error('refused');
    const { job } = await startJob(h, store);
    expect(await uploads.attachments.assign(store, job.id)).toBe(2);
    const claims: JobTokenClaims = { jobId: job.id, storeId: store, accountId: ACCOUNT_ID, scopes: ['theme'] };

    const asked = rig.workshops();
    expect((await uploads.reader.read(claims, {})).files.map((f) => f.name)).toEqual(['menu.pdf', 'menu.docx']);
    expect(rig.workshops()).toBe(asked);
    const fromPdf = await uploads.reader.read(claims, { id: pdf.file.id });
    expect(fromPdf.file?.text).toContain('برجر لحم - 25 ريال');
    expect(fromPdf.file?.text).toContain('-----BEGIN FILE (menu.pdf)-----');
    expect((await uploads.reader.read(claims, { id: docx.file.id })).file?.text).toContain('أسعارنا بالريال');
    expect(rig.workshops()).toBe(asked + 2);
    expect(await rig.leftovers()).toBe(0);

    const { job: foreignJob } = await startJob(h, other);
    const foreign: JobTokenClaims = { jobId: foreignJob.id, storeId: other, accountId: ACCOUNT_ID, scopes: ['theme'] };
    expect((await uploads.reader.read(foreign, {})).files).toEqual([]);
    await expect(uploads.reader.read(foreign, { id: pdf.file.id })).rejects.toBeInstanceOf(AppError);
    await expect(uploads.reader.read({ ...foreign, storeId: store }, { id: pdf.file.id })).rejects.toBeInstanceOf(AppError);
  });

  it('keeps the tier choice in the same composition and refuses a stand-in workshop in production', async () => {
    const uploads = createStudioUploads({ db: h.td.db, clock: h.clock, runner: rig.runner });
    const store = await addStore(h);
    await uploads.tierChoices.set(store, 'balanced');
    expect(await createStudioUploads({ db: h.td.db, clock: h.clock, runner: rig.runner }).tierChoices.get(store)).toBe('balanced');
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(() => createStudioUploads({ db: h.td.db, clock: h.clock, runner: rig.runner })).toThrow(/production/u);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
