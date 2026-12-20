// The platform font list (spec 11.5): fonts the platform serves itself, from
// `themes/_fonts/`, at `/_fonts/<file>` on every store and preview address.
// A theme links `/_fonts/<slug>.css`; the stylesheet names the woff2 files
// beside it. Nothing here is fetched from another site, and nothing outside the
// folder's own stylesheets and woff2 files is ever served.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fontSlug, PLATFORM_FONTS_PREFIX, type PlatformFontFile, type PlatformFonts } from '../../application/platform-fonts.ts';

export { fontSlug, PLATFORM_FONTS_PREFIX };
export type { PlatformFontFile, PlatformFonts };

export const PLATFORM_FONTS_DIR = fileURLToPath(new URL('../../../../../themes/_fonts/', import.meta.url));

const FILE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.(css|woff2)$/u;
const TYPES: Readonly<Record<string, string>> = { css: 'text/css; charset=utf-8', woff2: 'font/woff2' };

export function createPlatformFonts(options: { readonly dir: string }): PlatformFonts {
  return {
    async read(file) {
      const match = FILE.exec(file);
      if (match === null) return undefined;
      try {
        return { body: await readFile(join(options.dir, file)), contentType: TYPES[match[1] ?? ''] ?? 'application/octet-stream' };
      } catch {
        return undefined;
      }
    },
  };
}
