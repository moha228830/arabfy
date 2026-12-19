/**
 * The English catalogue for the interface (#200), keyed by the Arabic exactly as the page writes it — whitespace and
 * bidi marks aside. A key with `{0}`, `{1}`… is a template (see i18n.js). It is kept in parts under `i18n/` (one file
 * stays under the size limit) and merged here, in this order; a key in two parts throws. `test/ui-english.test.ts`
 * fails on any Arabic the page writes that is neither here nor still listed as pending.
 *
 * Voice: the product's English is plain and direct, like its Arabic — «Publish», not «Proceed to publication».
 */
// oxlint-disable-next-line import/extensions
import { mergeParts } from './i18n/merge.js';
// oxlint-disable-next-line import/extensions
import { PAGE_SHELL } from './i18n/page-shell.js';
// oxlint-disable-next-line import/extensions
import { PAGE_SCREENS_1 } from './i18n/page-screens-1.js';
// oxlint-disable-next-line import/extensions
import { PAGE_SCREENS_2 } from './i18n/page-screens-2.js';
// oxlint-disable-next-line import/extensions
import { PAGE_SANONO } from './i18n/page-sanono.js';
// oxlint-disable-next-line import/extensions
import { PAGE_SUPER } from './i18n/page-super.js';

export const EN = mergeParts({ 'page-shell': PAGE_SHELL, 'page-screens-1': PAGE_SCREENS_1, 'page-screens-2': PAGE_SCREENS_2, 'page-sanono': PAGE_SANONO, 'page-super': PAGE_SUPER });
