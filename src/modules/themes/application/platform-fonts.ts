// The platform font list as a port (spec 11.5): fonts the platform serves itself
// at `/_fonts/<file>` on every store and preview address, so no theme ever
// loads a font from another site. The files are in `themes/_fonts/`; the
// adapter that reads them is in infra.

/** The path prefix the fonts are served under, on the address the theme's own pages come from. */
export const PLATFORM_FONTS_PREFIX = '/_fonts/';

export interface PlatformFontFile {
  readonly body: Buffer;
  readonly contentType: string;
}

export interface PlatformFonts {
  /** A stylesheet or woff2 file by its name; undefined for anything else, including a path that tries to leave the folder. */
  read(file: string): Promise<PlatformFontFile | undefined>;
}

/** `IBM Plex Sans Arabic` -> `ibm-plex-sans-arabic`: the file stem of a font name. */
export function fontSlug(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/gu, '-');
}
