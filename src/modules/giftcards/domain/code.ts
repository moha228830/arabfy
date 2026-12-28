// Gift card codes (spec 18.14): sixteen characters of an alphabet without look-alikes (no 0 or O, no 1, I or L), in
// groups of four for reading. The database keeps a one-way hash of the code and its last four characters.
import { createHash } from 'node:crypto';

export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_LENGTH = 16;
const GROUP = 4;
/** The most cards one order may be paid with. */
export const MAX_CARDS_PER_ORDER = 3;

export const grouped = (code: string): string => (code.match(new RegExp(`.{1,${GROUP}}`, 'gu')) ?? []).join('-');

export function newCode(random: (size: number) => Uint8Array): string {
  // Rejection sampling: each character is equally likely.
  const limit = 256 - (256 % CODE_ALPHABET.length);
  let code = '';
  while (code.length < CODE_LENGTH) {
    for (const byte of random(CODE_LENGTH)) {
      if (code.length < CODE_LENGTH && byte < limit) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    }
  }
  return code;
}

/** What was typed, as a code is kept: no spaces or dashes, capitals. Undefined when it cannot be a code. */
export function normalizeCode(typed: string): string | undefined {
  const code = typed
    .replaceAll(/[\s-]/gu, '')
    .replaceAll(/[\u0660-\u0669]/gu, (d) => String(d.charCodeAt(0) - 0x660))
    .toUpperCase();
  return code.length === CODE_LENGTH && /^[23456789A-HJKMNP-Z]+$/u.test(code) ? code : undefined;
}

export const codeHash = (storeId: string, code: string): string => createHash('sha256').update(`${storeId}:${code}`).digest('hex');
