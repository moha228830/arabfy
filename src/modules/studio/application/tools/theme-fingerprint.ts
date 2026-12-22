// A short name for the exact content of a theme: what look_at_pages records for the theme it looked at, and what the
// runner compares with the theme the engine left behind (spec 11.8). Equal fingerprints mean the last look saw this very
// theme, so a look after the last change is a fact the server holds, not something the engine says about itself.
import { createHash } from 'node:crypto';

export interface FingerprintedTheme {
  readonly files: Readonly<Record<string, string>>;
  readonly binaryContents?: Readonly<Record<string, Uint8Array>> | undefined;
}

export function themeFingerprint(theme: FingerprintedTheme): string {
  const hash = createHash('sha256');
  for (const path of Object.keys(theme.files).toSorted()) hash.update(`t\0${path}\0${theme.files[path] ?? ''}\0`);
  const binaries = theme.binaryContents ?? {};
  for (const path of Object.keys(binaries).toSorted()) {
    hash.update(`b\0${path}\0`);
    hash.update(binaries[path] ?? new Uint8Array());
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 32);
}
