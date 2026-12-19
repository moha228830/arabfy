// The pictures of the sample store, from themes/sample-media (spec 11.5: the
// sample store's products have images). Served in development and tests only;
// production wires nothing here. A name is one plain file name with a known
// image extension: no folders, no dots at the front, no SVG.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SampleMedia } from '../../application/storefront/index.ts';

const NAME = /^[a-z0-9][a-z0-9_-]*\.(png|jpg|jpeg|webp)$/u;
const TYPES: ReadonlyMap<string, string> = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
]);

export function createSampleMedia(root: string): SampleMedia {
  return {
    async read(name) {
      const match = NAME.exec(name);
      const contentType = TYPES.get(match?.[1] ?? '');
      if (contentType === undefined) return undefined;
      try {
        return { body: await readFile(join(root, name)), contentType };
      } catch {
        return undefined;
      }
    },
  };
}
