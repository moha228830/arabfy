// Colour arithmetic shared by the starters and the presets: relative luminance and the WCAG contrast ratio.
const HEX = /^#[0-9a-f]{6}$/iu;

export function isHexColour(value: string): value is `#${string}` {
  return HEX.test(value);
}

/** Relative luminance of a `#rrggbb` colour (WCAG 2). */
export function luminanceOf(hex: string): number {
  const channel = (at: number): number => {
    const v = parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** The WCAG contrast ratio of two luminances (1 to 21). */
export function contrastOfLuminance(a: number, b: number): number {
  const [hi, lo] = a >= b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

/** The WCAG contrast ratio of two `#rrggbb` colours. */
export function contrastRatio(a: string, b: string): number {
  return contrastOfLuminance(luminanceOf(a), luminanceOf(b));
}
