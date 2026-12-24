// The merchant's preview address (spec 13.3): the token in it is stable while he works. Every
// `/state` renews it, and it rotates only when the theme version it shows changes (the build
// finished: the frame is meant to reload) or after the idle time with nobody asking. A token
// that moved on its own would reload the frame under his hands.
import type { Clock } from '../../../kernel/clock.ts';
import type { CompatStudio } from './studio-port.ts';

interface Held {
  readonly token: string;
  readonly versionId: string;
  seenAt: number;
}

export interface PreviewKeeper {
  /** The token to show for this version of this store, issued now or kept from before. */
  tokenFor(storeId: string, versionId: string): Promise<string>;
}

export function createPreviewKeeper(studio: Pick<CompatStudio, 'previews' | 'previewIdleMs'>, clock: Clock): PreviewKeeper {
  const held = new Map<string, Held>();
  const turns = new Map<string, Promise<unknown>>();

  async function resolve(storeId: string, versionId: string): Promise<string> {
    const now = clock.now().getTime();
    const kept = held.get(storeId);
    if (kept !== undefined && kept.versionId === versionId && now - kept.seenAt < studio.previewIdleMs && (await studio.previews.renew(storeId, kept.token))) {
      kept.seenAt = now;
      return kept.token;
    }
    const { token } = await studio.previews.issue(storeId, versionId);
    held.set(storeId, { token, versionId, seenAt: now });
    return token;
  }

  return {
    // One at a time per store: two ticks arriving together must not issue two tokens (the frame would load twice).
    tokenFor(storeId, versionId) {
      const turn = (turns.get(storeId) ?? Promise.resolve()).catch(() => undefined).then(() => resolve(storeId, versionId));
      turns.set(storeId, turn);
      return turn;
    },
  };
}

// disposable-cache: one keeper per studio object of this process; it only serialises token issue and holds nothing the database lacks
const keepers = new WeakMap<object, PreviewKeeper>();

/** One keeper for each studio, so every route of a deployment shares it. */
export function keeperOf(studio: CompatStudio, clock: Clock): PreviewKeeper {
  const existing = keepers.get(studio);
  if (existing !== undefined) return existing;
  const made = createPreviewKeeper(studio, clock);
  keepers.set(studio, made);
  return made;
}
