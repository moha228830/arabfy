// What the locale sweep (UI-1) knows is wrong in nobel's own page and may not fix: apps/web is nobel's page byte for
// byte (spec 13.1, apps/web/UPSTREAM holds its hashes), so a difference from the rule is reported, not edited.
// Each entry names the string, the screen it shows on and why it stands here. An entry nobody sees any more is
// harmless; an entry that hides something new is the risk, so each is the exact text and not a pattern.
export interface Known {
  readonly screen: string;
  readonly lang: 'ar' | 'en';
  readonly text: RegExp;
  readonly why: string;
}

/**
 * Nobel's page spreads Arabic letters on purpose in its headings (negative tracking on `.sb-h1`, `.ld-brand-word`,
 * `h2` of the guide band, `strong` in the price cards, positive on `.sb-eyebrow` and `.sanono-tier`; apps/web/sawiha-2026.css),
 * which stops Arabic letters joining as they should. Reported; the page is not edited, so the sweep skips this one check there.
 */
export const NOBEL_SPACES_ARABIC = true;

export const NOBEL_KNOWN: readonly Known[] = [
  {
    screen: 'nobel:editor',
    lang: 'en',
    text: /^جاهزة$/u,
    why: 'the editor\'s preview pill (#preview-state) is written in Arabic whatever the language: the pill is set from a fixed Arabic word in index.html and the English catalogue has no entry for it',
  },
];

/**
 * Nobel's fixed WhatsApp support button (`#support-fab`, apps/web/sawiha-2026.css) floats over the bottom of the recovery-codes
 * screen on phones and covers its footer links and the continue button. Reported; the page is not edited. Only this one
 * button on this one screen is let through, so any other overlap there still fails.
 */
export const NOBEL_LAYOUT_KNOWN: readonly { readonly screen: string; readonly text: RegExp }[] = [
  { screen: 'nobel:recovery-codes', text: /overlap: a#support-fab\.store-fab|and a#support-fab\.store-fab/u },
];
