// The confirmations module's public surface (spec 18.16): cash-on-delivery confirmation by WhatsApp.
export { createConfirmationsService, MAX_PAGE } from './application/service.ts';
export type { ConfirmationPage, ConfirmationsDeps, ConfirmationsService, ListInput } from './application/service.ts';
export type { ConfirmationItem, ConfirmationPorts, ConfirmationRow, ConfirmationsRepository, ConfirmationsTx, OrderForConfirmation } from './application/ports.ts';
export { CONFIRM_REASON, CONFIRMATION_MODES, CONFIRMATION_STATES, DECLINE_REASON, DEFAULT_SETTINGS, MAX_RESENDS, RESEND_GAP_MS } from './domain/confirmation.ts';
export type { ConfirmationMode, ConfirmationOutcome, ConfirmationSettings, ConfirmationState } from './domain/confirmation.ts';
