/**
 * The English for what the server says (#200): refusals, notices, status lines, plan and example names — sentences
 * written in `src/` that reach the page through an API answer. Keyed by the Arabic, like i18n-en.js, which wins where
 * both know a sentence. The model's own words and a merchant's content are not here: they are never translated.
 * Kept in parts under `i18n/`, merged here; a key in two parts throws.
 */
// oxlint-disable-next-line import/extensions
import { mergeParts } from './i18n/merge.js';
// oxlint-disable-next-line import/extensions
import { SERVER_1 } from './i18n/server-1.js';
// oxlint-disable-next-line import/extensions
import { SERVER_2 } from './i18n/server-2.js';
// oxlint-disable-next-line import/extensions
import { SERVER_3 } from './i18n/server-3.js';

export const EN_SERVER = mergeParts({ 'server-1': SERVER_1, 'server-2': SERVER_2, 'server-3': SERVER_3 });
