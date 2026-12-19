// What spec 13.2 hides on the landing, the sign-in sheet and the home: one list, read by the hidden-items
// test (UI-6, they must have no box) and by the parity test (UI-4, nobel's page has them removed before
// the two are compared). The editor's own entries join it in m6.

/** Of the landing: the pricing section and its link, the currency pickers, the Google door. */
export const LANDING_GONE = ['#ld-pricing', '#ld-pricing-mount', '[data-currency-pick]', '#ld-google', 'a[href="#ld-pricing"]', 'a[href^="/api/auth/google"]'] as const;

/** Of the sign-in sheet. */
export const SHEET_GONE = ['#google-door', '#google-btn'] as const;

/** Of the signed-in home. */
export const HOME_GONE = [
  '#nav-domains',
  '#nav-hosting',
  '#home-tpl-tabs',
  '#example-marketplace',
  '#source-github',
  '[data-source-mode="url"]',
  '#stack-toggle',
  '#stack-app',
  '[data-go="domains"]',
  '[data-currency-pick]',
] as const;

export const HIDDEN_CSS = [...LANDING_GONE, ...SHEET_GONE, ...HOME_GONE].map((selector) => `${selector}{display:none !important}`).join('\n');
