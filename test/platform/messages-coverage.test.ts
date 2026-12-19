// Every code the identity and stores modules can refuse with has a sentence in
// both languages (spec 15: the code is for machines, the message for the person).
// The codes are read from the source, so a new refusal without words fails here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { IDENTITY_MESSAGES } from '../../src/modules/identity/http/messages.ts';
import { STORES_MESSAGES } from '../../src/modules/stores/http/messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { listFilesRecursive } from '../support/list-files.ts';

const ROOT = fileURLToPath(new URL('../../src/modules/', import.meta.url));

// Codes made from a template: `password.${problem}` and `store.subdomain_${reason}`.
const DYNAMIC: Readonly<Record<string, readonly string[]>> = {
  'password.${problem}': ['password.too_short', 'password.too_long', 'password.too_common', 'password.same_as_email'],
  'store.subdomain_${check.reason}': ['store.subdomain_length', 'store.subdomain_characters', 'store.subdomain_edge_hyphen', 'store.subdomain_double_hyphen', 'store.subdomain_reserved'],
};
// Raised and answered as a 500, or a programmer error no request can reach (the words of an internal error never leave the server).
const INTERNAL = new Set(['sweeper.batch_invalid', 'store.vanished', 'store.member_vanished', 'stores.unreadable_row']);

async function codesOf(module: 'identity' | 'stores'): Promise<string[]> {
  const files = (await listFilesRecursive(join(ROOT, module))).filter((f) => f.endsWith('.ts'));
  const found = new Set<string>();
  for (const file of files) {
    for (const match of readFileSync(file, 'utf8').matchAll(/new AppError\('([a-z_]+)', *[`']([^`']+)[`']/gu)) {
      const code = match[2] ?? '';
      for (const real of DYNAMIC[code] ?? [code]) found.add(real);
    }
  }
  // A code the kernel already has words for (auth.required, store.not_found) is answered by the kernel's dictionary.
  return [...found].filter((code) => !INTERNAL.has(code) && !Object.hasOwn(KERNEL_MESSAGES.en, code)).toSorted();
}

describe.each([
  ['identity', IDENTITY_MESSAGES],
  ['stores', STORES_MESSAGES],
] as const)('the %s refusals', (module, dictionaries) => {
  it('have a message in Arabic and in English', async () => {
    const codes = await codesOf(module);
    expect(codes.length).toBeGreaterThan(5);
    for (const code of codes) {
      expect(dictionaries.ar[code], `ar ${code}`).toBeTruthy();
      expect(dictionaries.en[code], `en ${code}`).toBeTruthy();
    }
  });

  it('have no message for a code nothing raises (a dead sentence is a lie waiting)', async () => {
    const codes = new Set(await codesOf(module));
    for (const language of ['ar', 'en'] as const) {
      for (const code of Object.keys(dictionaries[language])) expect(codes.has(code), `${language} ${code}`).toBe(true);
    }
  });

  it('say the same codes in both languages', () => {
    expect(Object.keys(dictionaries.ar).toSorted()).toEqual(Object.keys(dictionaries.en).toSorted());
  });
});

describe('the merged catalog', () => {
  const catalog = createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES));

  it('answers a code of each module, and the kernel still answers its own', () => {
    expect(catalog.lookup('password.too_short', 'en')).toBeTruthy();
    expect(catalog.lookup('store.owner_email_unconfirmed', 'ar')).toBeTruthy();
    expect(catalog.lookup('auth.required', 'en')).toBe(KERNEL_MESSAGES.en['auth.required']);
  });

  it('refuses two dictionaries that give one code two sentences', () => {
    expect(() => mergeMessages(KERNEL_MESSAGES, { ar: { 'auth.required': 'x' }, en: { 'auth.required': 'y' } })).toThrow(/auth\.required/);
  });

  it('accepts two dictionaries that agree', () => {
    expect(() => mergeMessages(KERNEL_MESSAGES, KERNEL_MESSAGES)).not.toThrow();
  });
});
