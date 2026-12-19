// What may be written down as a password (spec section 8): at least 10
// characters, not one of the common leaked ones. No composition rules ("one
// digit and one symbol"): they produce `Password1!` across a whole customer
// base, and a refusal must be readable by someone who is not a developer.
//
// This governs what is WRITTEN (register, change, recover). Logging in is
// never judged by it: an older password must keep working whatever the rule
// becomes.
import { COMMON_PASSWORDS, foldForCommonList } from './common-passwords.ts';

export const MIN_PASSWORD_LENGTH = 10;
/** Not a policy: hashing cost grows with the input, so the input is bounded. */
export const MAX_PASSWORD_LENGTH = 256;

export type PasswordProblem = 'too_short' | 'too_long' | 'too_common' | 'same_as_email';

/** Length is counted in characters (code points), so ten Arabic letters are enough. */
export function passwordLength(password: string): number {
  return Array.from(password).length;
}

function oneRepeatedCharacter(folded: string): boolean {
  const [first] = folded;
  if (first === undefined) return false;
  for (const ch of folded) if (ch !== first) return false;
  return true;
}

export function checkPassword(password: string, email: string): PasswordProblem | undefined {
  const length = passwordLength(password);
  if (length < MIN_PASSWORD_LENGTH) return 'too_short';
  if (length > MAX_PASSWORD_LENGTH) return 'too_long';
  const folded = foldForCommonList(password);
  if (COMMON_PASSWORDS.has(folded) || oneRepeatedCharacter(folded)) return 'too_common';
  if (folded === email.trim().toLowerCase()) return 'same_as_email';
  return undefined;
}
