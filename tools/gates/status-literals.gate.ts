// Spec 18.2 (PLT-8): what an order's status means is decided in one file,
// src/modules/orders/domain/machines.ts (which payment method is which, in
// payment-methods.ts next to it, and how the payment status follows the ledger, in ledger.ts). Elsewhere in the modules, code asks those files
// (`awaitsConfirmation`, `shopperStage`, …) instead of comparing a status to a
// literal of its own. Flagged: `===`, `!==` or `case` against a value that only
// the order machines use. Words other machines share (`cancelled`, `completed`,
// `pending` …) are left out, so a job's or a payment's own states never trip it.
// SQL lives in infra/ and is checked against the table by the database, so infra
// is not scanned. There is no allowlist: none is needed.
import { readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenize } from './lib/imports.ts';
import { listFiles } from './lib/walk.ts';

export const ORDER_ONLY: ReadonlySet<string> = new Set([
  'pending_confirmation',
  'unfulfilled',
  'preparing',
  'out_for_delivery',
  'delivered',
  'delivery_failed',
  'returned_to_merchant',
  'collected',
  'voided',
  'refunded',
  'cod',
  'manual',
]);

const OWNERS: ReadonlySet<string> = new Set([
  'src/modules/orders/domain/machines.ts',
  'src/modules/orders/domain/payment-methods.ts',
  // How the payment status follows the ledger (spec 18.3), mirrored by the database.
  'src/modules/orders/domain/ledger.ts',
]);

export async function check(rootDir: string): Promise<string[]> {
  const problems: string[] = [];
  for (const abs of await listFiles(join(rootDir, 'src/modules'), ['.ts'])) {
    const file = relative(rootDir, abs).split(sep).join('/');
    if (OWNERS.has(file) || file.includes('/infra/')) continue;
    const tokens = tokenize(await readFile(abs, 'utf8'));
    tokens.forEach((token, i) => {
      if (token.kind !== 'string' || !ORDER_ONLY.has(token.text)) return;
      const before = tokens
        .slice(Math.max(0, i - 3), i)
        .map((t) => t.text)
        .join('');
      const after = tokens
        .slice(i + 1, i + 4)
        .map((t) => t.text)
        .join('');
      const compared = before.endsWith('===') || before.endsWith('!==') || before.endsWith('case') || after.startsWith('===') || after.startsWith('!==');
      if (compared) problems.push(`${file}:${token.line} compares a status to '${token.text}': ask orders/domain/machines.ts instead`);
    });
  }
  return problems;
}

export async function run(): Promise<string[]> {
  return check(fileURLToPath(new URL('../..', import.meta.url)));
}
