// What an upload may be (spec 11.1 b5, 17). The image cap is the spec's: an
// image is at most 2 MiB. The font cap, the side and the area are not in the
// spec: they are open questions in the m4 report, chosen here so that a phone
// photo (12 MP) passes and a decompression bomb in a header does not.
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_FONT_BYTES = 512 * 1024;
export const MAX_IMAGE_SIDE = 4096;
export const MAX_IMAGE_PIXELS = 16_000_000;
