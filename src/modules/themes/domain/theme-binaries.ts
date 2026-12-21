// The binary files of a theme version (spec 11.1): the images and fonts under assets/. A version never
// changes, so its binaries are stored with it (theme_binaries, beside the text files in theme_files) and
// travel with every copy of it: a build's seed, an editor save, a starter, a publish. What a binary may be
// and how big is the contract's (THEME_FOLDERS, LIMITS); this file names the shape and the content types.

/** Binary files by path (e.g. "assets/hero.jpg"), as their bytes. Text files are never here. */
export type ThemeBinaries = Readonly<Record<string, Uint8Array>>;

export const NO_BINARIES: ThemeBinaries = Object.freeze({});

/** The content type a stored binary is served with, by extension. Anything else is not served. */
export const BINARY_CONTENT_TYPES: ReadonlyMap<string, string> = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.woff2', 'font/woff2'],
]);

/** The content type for a binary path, or undefined when the extension is not a served binary. */
export function binaryContentType(path: string): string | undefined {
  const dot = path.lastIndexOf('.');
  return dot === -1 ? undefined : BINARY_CONTENT_TYPES.get(path.slice(dot).toLowerCase());
}
