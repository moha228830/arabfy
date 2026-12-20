// The time rules of the admin host (spec 8, 13.5), in one place.
/** An entry into a merchant's store lasts exactly this long, never renewed (UI-9). */
export const ENTRY_MS = 30 * 60 * 1000;
/** The admin cookie session ends after this long without a request. */
export const ADMIN_SESSION_IDLE_MS = 4 * 60 * 60 * 1000;
/** The cookies are set for the session's longest life; the server is the one that decides. */
export const ADMIN_SESSION_COOKIE_SECONDS = 12 * 60 * 60;
export const REASON_MAX = 500;
export const RECOVERY_CODE_COUNT = 8;
/** A written reason is a sentence, not a letter. */
export const REASON_MIN = 5;
/** Bearer tokens of an entry start with this, so the merchant authenticator knows whom to ask. */
export const ENTRY_TOKEN_PREFIX = 'imp_';
