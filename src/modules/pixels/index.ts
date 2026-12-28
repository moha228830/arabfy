// The pixels module's public surface (spec 18.16).
export { createPixelsService, purchaseClaim, CLAIM_WINDOW_MS, MAX_EVENT_ATTEMPTS, eventBackoff, major } from './application/service.ts';
export type { PixelSettings, PixelsDeps, PixelsService, Purchase } from './application/service.ts';
export type { EnabledPixel, PixelsRepository, PixelsTx, ServerEvents, ServerPurchase, ServerResult } from './application/ports.ts';
export { PIXEL_CLAIM_PATH, PIXEL_FRAME_PATH, PIXEL_SCRIPT_PATH, pixelFrame, pixelTag, withPixelFrame, withPixelTag } from './domain/pixel.ts';
export type { Loader, PageEvent, PixelDefinition, PolicySources, StorePixels } from './domain/pixel.ts';
