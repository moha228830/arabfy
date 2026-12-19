// The time rules of spec section 8, in one place.
export const SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
export const STREAM_TICKET_MS = 60 * 1000;
export const EMAIL_CODE_MS = 30 * 60 * 1000;
export const EMAIL_CODE_MAX_WRONG_TRIES = 5;
export const EMAIL_CODE_SENDS_PER_HOUR = 5;
export const HOUR_MS = 60 * 60 * 1000;

export type SignupMode = 'list' | 'open';
