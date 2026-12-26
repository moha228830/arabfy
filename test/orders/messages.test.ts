// Every code the orders module can refuse with has a sentence in both languages
// (spec 15: the code is for machines, the message for the person). The codes are read
// from the source and from the migration, so a new refusal without words fails here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KERNEL_MESSAGES } from '../../src/kernel/http/messages.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { listFilesRecursive } from '../support/list-files.ts';

const ROOT = fileURLToPath(new URL('../../src/modules/orders/', import.meta.url));
// Raised and answered as a 500 (the words of an internal error never leave the server), or raised by the
// database and turned into one of the codes above by infra/errors.ts, or a code another module words.
const INTERNAL = new Set(['orders.unreadable_row', 'orders.vanished', 'orders.quote_invalid', 'orders.transition_mismatch', 'payments.refund_not_written']);

async function codes(): Promise<string[]> {
  const found = new Set<string>();
  for (const file of (await listFilesRecursive(ROOT)).filter((f) => f.endsWith('.ts') && !f.includes(join('http', 'messages')))) {
    for (const match of readFileSync(file, 'utf8').matchAll(/AppError\('[a-z_]+',\s*'((?:orders|payments|returns)\.[a-z_]+)'/gu)) found.add(match[1] ?? '');
    for (const match of readFileSync(file, 'utf8').matchAll(/invalid\('((?:orders|payments|returns)\.[a-z_]+)'/gu)) found.add(match[1] ?? '');
    // The table of what the database raises, in infra/errors.ts: its answers.
    for (const match of readFileSync(file, 'utf8').matchAll(/\['[a-z_.]+', '[a-z_]+', '((?:orders|payments|returns)\.[a-z_]+)'\]/gu)) found.add(match[1] ?? '');
    for (const match of readFileSync(file, 'utf8').matchAll(/\['conflict', '((?:orders|payments|returns)\.[a-z_]+)'\]/gu)) found.add(match[1] ?? '');
  }
  return [...found].filter((c) => !INTERNAL.has(c) && !Object.hasOwn(KERNEL_MESSAGES.en, c)).toSorted();
}

describe('the orders refusals', () => {
  it('have a message in Arabic and in English', async () => {
    const all = await codes();
    expect(all.length).toBeGreaterThan(25);
    for (const code of all) {
      expect(ORDERS_MESSAGES.ar[code], `ar ${code}`).toBeTruthy();
      expect(ORDERS_MESSAGES.en[code], `en ${code}`).toBeTruthy();
    }
  });

  it('have no message for a code nothing raises', async () => {
    const all = new Set(await codes());
    for (const language of ['ar', 'en'] as const) for (const code of Object.keys(ORDERS_MESSAGES[language])) expect(all.has(code), `${language} ${code}`).toBe(true);
  });

  it('say the same codes in both languages', () => {
    expect(Object.keys(ORDERS_MESSAGES.ar).toSorted()).toEqual(Object.keys(ORDERS_MESSAGES.en).toSorted());
  });
});
