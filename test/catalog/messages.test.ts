// Every code the catalog can refuse with has a sentence in both languages
// (spec 15: the code is for machines, the message for the person). The codes are
// read from the source, so a new refusal without words fails here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KERNEL_MESSAGES } from '../../src/kernel/http/messages.ts';
import { CATALOG_MESSAGES } from '../../src/modules/catalog/http/messages.ts';
import { listFilesRecursive } from '../support/list-files.ts';

const ROOT = fileURLToPath(new URL('../../src/modules/catalog/', import.meta.url));
const SQL = fileURLToPath(new URL('../../db/migrations/0011_catalog.sql', import.meta.url));
// Raised and answered as a 500: the words of an internal error never leave the server.
const INTERNAL = new Set(['catalog.unreadable_row', 'catalog.context']);

async function codes(): Promise<string[]> {
  const found = new Set<string>();
  for (const file of (await listFilesRecursive(ROOT)).filter((f) => f.endsWith('.ts') && !f.includes(join('http', 'messages')))) {
    for (const match of readFileSync(file, 'utf8').matchAll(/'(catalog\.[a-z_]+)'/gu)) found.add(match[1] ?? '');
  }
  // The database raises these (migration 0011); the repository turns them into the errors above.
  for (const match of readFileSync(SQL, 'utf8').matchAll(/RAISE EXCEPTION '(catalog\.[a-z_]+):/gu)) found.add(match[1] ?? '');
  return [...found].filter((c) => !INTERNAL.has(c) && !Object.hasOwn(KERNEL_MESSAGES.en, c)).toSorted();
}

describe('the catalog refusals', () => {
  it('have a message in Arabic and in English', async () => {
    const all = await codes();
    expect(all.length).toBeGreaterThan(15);
    for (const code of all) {
      expect(CATALOG_MESSAGES.ar[code], `ar ${code}`).toBeTruthy();
      expect(CATALOG_MESSAGES.en[code], `en ${code}`).toBeTruthy();
    }
  });

  it('have no message for a code nothing raises', async () => {
    const all = new Set(await codes());
    for (const language of ['ar', 'en'] as const) for (const code of Object.keys(CATALOG_MESSAGES[language])) expect(all.has(code), `${language} ${code}`).toBe(true);
  });

  it('say the same codes in both languages', () => {
    expect(Object.keys(CATALOG_MESSAGES.ar).toSorted()).toEqual(Object.keys(CATALOG_MESSAGES.en).toSorted());
  });
});
