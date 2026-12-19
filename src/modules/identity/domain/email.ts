// How an address is spelled once, and the least we check about it. Nothing
// here can prove an address is deliverable; a confirmation code does that.

/** One spelling per address, so a capital letter or a stray space is not a second account. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// ASCII only: the database keeps the address in lower case and checks it with its own lower(),
// which can disagree with JavaScript's for a few non-ASCII letters. Refusing them is safer than
// storing an address the two would spell differently.
const SHAPE = /^[!-~]+@[!-~]+\.[!-~]+$/;

/** Takes an already normalised address. */
export function isEmailShaped(email: string): boolean {
  if (email.length > 254) return false;
  if (email.split('@').length !== 2) return false;
  return SHAPE.test(email);
}
