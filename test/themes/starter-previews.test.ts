// Audit item 6: two template cards showed the same picture. Each ready theme has its own preview picture, per language,
// and the catalogue points every card at its own.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { STARTER_THEMES } from '../../src/modules/themes/domain/starter-catalog.ts';

const DIR = fileURLToPath(new URL('../../themes/_previews/', import.meta.url));

describe('the previews of the ready themes', () => {
  it.each(['ar', 'en'])('are all different pictures (%s), and each card names its own', async (language) => {
    const sums = new Set<string>();
    for (const theme of STARTER_THEMES) {
      sums.add(createHash('sha256').update(await readFile(`${DIR}${theme.id}/shot-${language}.webp`)).digest('hex'));
      expect(theme.previewPath).toContain(`/${theme.id}/`);
    }
    expect(sums.size).toBe(STARTER_THEMES.length);
  });
});
