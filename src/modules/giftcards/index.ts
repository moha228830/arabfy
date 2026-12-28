// The gift cards module's public surface (spec 18.14).
export { createGiftCardService } from './application/service.ts';
export type { GiftCardDeps, GiftCardService, IssueInput, ShopperCard } from './application/service.ts';
export type { CodeVault, GiftCardMail } from './application/ports.ts';
export { CODE_ALPHABET, MAX_CARDS_PER_ORDER, codeHash, grouped, newCode, normalizeCode } from './domain/code.ts';
export type { CardDetail, CardView, GiftProduct, OrderGiftCards } from './domain/types.ts';
