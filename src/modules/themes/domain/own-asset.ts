// A picture of the theme's own, named without a version (docs/spec/theme-liquid.md, image_picker): `/assets/hero.jpg`
// is the file `assets/hero.jpg` of whichever version is being drawn. It is how a build's generated picture reaches an
// image setting: the version's number does not exist yet when the template is written, and a merchant can still
// change the picture in the editor because it stays a setting, not a name fixed in a section's markup.
const OWN_ASSET = /^\/assets\/([A-Za-z0-9][A-Za-z0-9._-]{0,120})$/u;

/** The file name under `assets/` when `src` names the theme's own file without a version; undefined for any other address. */
export function ownAssetOf(src: string): string | undefined {
  const name = OWN_ASSET.exec(src)?.[1];
  return name === undefined || name.includes('..') ? undefined : name;
}
