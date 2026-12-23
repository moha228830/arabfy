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

function mix(hex: string, towards: 0 | 255, share: number): `#${string}` {
  const channel = (at: number): string => {
    const v = parseInt(hex.slice(at, at + 2), 16);
    return Math.round(v + (towards - v) * share).toString(16).padStart(2, '0');
  };
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

const STEPS = 50;

/**
 * `colour`, moved towards black or towards white by the least that makes it reach `min` against every one of
 * `backgrounds`; the colour itself when it already does. The hue is kept: only the lightness moves. When no shade of it
 * reaches `min` (two backgrounds far apart), the shade that reads best is returned.
 */
export function readableOn(colour: string, backgrounds: readonly string[], min: number): `#${string}` {
  const worst = (c: string): number => Math.min(...backgrounds.map((b) => contrastRatio(c, b)));
  let best: `#${string}` = `#${colour.slice(1).toLowerCase()}`;
  let bestRatio = worst(best);
  if (bestRatio >= min) return best;
  for (let step = 1; step <= STEPS; step += 1) {
    for (const towards of [0, 255] as const) {
      const shade = mix(colour, towards, step / STEPS);
      const ratio = worst(shade);
      if (ratio >= min) return shade;
      if (ratio > bestRatio) [best, bestRatio] = [shade, ratio];
    }
  }
  return best;
}
