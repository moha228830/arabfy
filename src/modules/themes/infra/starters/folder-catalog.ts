// The ready themes read from their folders (`themes/<id>/`) as gate input. Only
// ids on the list are read, so an id can never name another folder.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GateTheme } from '../../application/gate/types.ts';
import type { StarterCatalog } from '../../application/starters.ts';
import { STARTER_THEMES } from '../../domain/starter-catalog.ts';
import { readThemeDirectory } from '../gate/theme-directory.ts';

export const THEMES_DIR = fileURLToPath(new URL('../../../../../themes/', import.meta.url));

export function createFolderCatalog(options: { readonly dir: string }): StarterCatalog {
  return {
    async load(id): Promise<GateTheme | undefined> {
      if (!STARTER_THEMES.some((s) => s.id === id)) return undefined;
      const { files, binaries, binaryContents, symlinks, extraTemplates } = await readThemeDirectory(join(options.dir, id));
      return { files, binaries, binaryContents, symlinks, extraTemplates };
    },
  };
}
