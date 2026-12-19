// BLD-20 (spec §12.7): an inflated zip or a document over the time limit is
// refused, and neither stops the job or the server. Every case runs against a
// real extraction workshop (docker, no network), and a good extraction follows
// each hostile one to show the next file is unharmed.
import { afterAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_EXTRACT_LIMITS, extractUpload } from '../../src/modules/studio/application/extract/index.ts';
import type { ExtractLimits, ExtractResult } from '../../src/modules/studio/application/extract/index.ts';
import { docxOf, endlessPdf, extractRig, readMenuPdf, zeroEntry, zipOf } from './extract-kit.ts';

// Real containers: slower than the default when the machine is busy.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const rig = extractRig('limits');
const limits = (over: Partial<ExtractLimits> = {}): ExtractLimits => ({ ...DEFAULT_EXTRACT_LIMITS, ...over });
const run = (name: string, bytes: Uint8Array, over: Partial<ExtractLimits> = {}): Promise<ExtractResult> => extractUpload({ name, bytes }, { limits: limits(over), runner: rig.runner });
const MIB = 1024 * 1024;

async function goodExtractionStillWorks(): Promise<void> {
  const out = await run('menu.pdf', readMenuPdf());
  expect(out.ok).toBe(true);
  if (out.ok) expect(out.text).toContain('قائمة الطعام');
}

afterAll(async () => {
  await rig.sweep();
});

describe('a zip bomb', () => {
  it('is refused from its directory before a workshop is even started, and the process stays small', async () => {
    const bomb = zipOf([await zeroEntry('[Content_Types].xml', 1024), await zeroEntry('word/document.xml', 300 * MIB)]);
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    const before = process.memoryUsage().rss;
    const started = rig.workshops();
    expect(await run('menu.docx', bomb)).toEqual({ ok: false, reason: 'zip_bomb' });
    expect(rig.workshops()).toBe(started);
    expect(process.memoryUsage().rss - before).toBeLessThan(150 * MIB);
    await goodExtractionStillWorks();
  });

  it('is refused at a high ratio even when it is small in total', async () => {
    const bomb = zipOf([await zeroEntry('[Content_Types].xml', 1024), await zeroEntry('word/document.xml', 12 * MIB)]);
    const started = rig.workshops();
    expect(await run('menu.docx', bomb)).toEqual({ ok: false, reason: 'zip_bomb' });
    expect(rig.workshops()).toBe(started);
    await goodExtractionStillWorks();
  });

  it('is refused while inflating when its directory lies about the size', async () => {
    // The directory claims 4 KB; the entry really inflates to 60 MiB. The directory check passes,
    // so the workshop is the one that stops it: it counts what it truly inflates, and the real
    // data does not match the size and checksum the directory gave.
    const real = await zeroEntry('word/document.xml', 60 * MIB);
    const bomb = zipOf([{ name: '[Content_Types].xml', data: Buffer.from('<Types/>') }, { ...real, declaredSize: 4096 }]);
    const started = rig.workshops();
    expect(await run('menu.docx', bomb)).toEqual({ ok: false, reason: 'unreadable' });
    expect(rig.workshops()).toBe(started + 1);
    await goodExtractionStillWorks();
  });

  it('is refused when an XML part declares entities that expand', async () => {
    const laughs = '<?xml version="1.0"?><!DOCTYPE l [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&b;</w:t></w:r></w:p></w:body></w:document>';
    const doc = zipOf([{ name: '[Content_Types].xml', data: Buffer.from('<Types/>') }, { name: 'word/document.xml', data: Buffer.from(laughs) }]);
    expect(await run('menu.docx', doc)).toEqual({ ok: false, reason: 'unreadable' });
    await goodExtractionStillWorks();
  });
});

describe('a document over the time limit', () => {
  it('is killed at the limit and refused, and the workshop is gone', async () => {
    // A file of a few KB that holds a million glyphs on one page: a reader never finishes it.
    const slow = endlessPdf(1_000_000);
    expect(slow.byteLength).toBeLessThan(64 * 1024);
    const started = Date.now();
    const out = await run('menu.pdf', slow, { wallTimeMs: 3000 });
    const took = Date.now() - started;
    expect(out).toEqual({ ok: false, reason: 'timeout' });
    // Reading this file to the end takes 40 s or more, so a 'timeout' well under that proves the
    // kill came at the wall. The rest is starting and removing a container, which a loaded
    // machine can stretch to many seconds; that is not the limit being tested here.
    expect(took).toBeLessThan(35_000);
    expect(await rig.leftovers()).toBe(0);
    await goodExtractionStillWorks();
  });
});

describe('an oversized file', () => {
  it('is refused by size and never copied anywhere', async () => {
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(3 * MIB, 0x20)]);
    const started = rig.workshops();
    expect(await run('menu.pdf', big, { maxInputBytes: 2 * MIB })).toEqual({ ok: false, reason: 'too_large' });
    expect(rig.workshops()).toBe(started);
    await goodExtractionStillWorks();
  });
});

describe('a file that lies about its type', () => {
  it('is refused, whichever way the lie goes', async () => {
    const started = rig.workshops();
    expect(await run('menu.pdf', docxOf([{ text: 'x' }]))).toEqual({ ok: false, reason: 'type_mismatch' });
    expect(await run('menu.docx', readMenuPdf())).toEqual({ ok: false, reason: 'type_mismatch' });
    expect(await run('menu.xlsx', Buffer.from('MZ\u0090\u0000\u0003\u0000\u0000\u0000', 'latin1'))).toEqual({ ok: false, reason: 'type_mismatch' });
    expect(rig.workshops()).toBe(started);
    await goodExtractionStillWorks();
  });

  it('is refused by the workshop when the type is only claimed in the first bytes', async () => {
    const hollow = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('this is not a pdf at all\n'.repeat(40))]);
    expect(await run('menu.pdf', hollow)).toEqual({ ok: false, reason: 'unreadable' });
    const brokenDocx = zipOf([{ name: '[Content_Types].xml', data: Buffer.from('<Types/>') }, { name: 'word/document.xml', data: Buffer.from('<w:document><w:body><w:p>') }]);
    expect(await run('menu.docx', brokenDocx)).toEqual({ ok: false, reason: 'unreadable' });
    await goodExtractionStillWorks();
  });
});

describe('after all of them', () => {
  it('no workshop is left running, and a good Word file still extracts', async () => {
    const out = await run('menu.docx', docxOf([{ text: 'برجر لحم' }]));
    expect(out).toMatchObject({ ok: true });
    expect(await rig.leftovers()).toBe(0);
  });
});
