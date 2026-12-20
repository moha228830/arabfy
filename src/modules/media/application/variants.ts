// The copies of a picture (spec 4.2). A copy is looked up by (store, hash of
// the original, width, format); when it is not there it is made, under a limit
// on how many are made at once, and kept. Callers of the same copy at the same
// moment share one run. The cache is only a cache: when it cannot be read the
// copy is made, and when it cannot be written the copy is still answered.
import type { MediaType } from '../domain/media.ts';
import { createLimiter, createSingleFlight } from './limiter.ts';
import type { DerivativeStore, ImageProcessor } from './ports.ts';

export interface VariantsDeps {
  readonly images: Pick<ImageProcessor, 'resize'>;
  readonly store: DerivativeStore;
  /** Copies made at the same time. */
  readonly concurrent: number;
  /** Copies allowed to wait for their turn; one more is refused with `media.busy`. */
  readonly queue: number;
}

export interface VariantSource {
  readonly storeId: string;
  readonly sha256: string;
  readonly contentType: MediaType;
  readonly width: number;
  /** The stored picture; asked for only when the copy has to be made. */
  readonly original: () => Promise<Uint8Array | undefined>;
}

export interface Variants {
  /** The copy, or undefined when the original is gone. */
  get(source: VariantSource): Promise<Uint8Array | undefined>;
}

export function createVariants({ images, store, concurrent, queue }: VariantsDeps): Variants {
  const limiter = createLimiter({ concurrent, queue });
  const flight = createSingleFlight<Uint8Array | undefined>();

  async function cached(source: VariantSource): Promise<Uint8Array | undefined> {
    try {
      return await store.get(source);
    } catch {
      return undefined;
    }
  }

  async function make(source: VariantSource): Promise<Uint8Array | undefined> {
    const kept = await cached(source);
    if (kept !== undefined) return kept;
    return limiter.run(async () => {
      // The original is read inside the limit, so the pictures held in memory are as few as the copies made.
      const original = await source.original();
      if (original === undefined) return undefined;
      const copy = await images.resize(original, source.contentType, source.width);
      await store.put(source, copy).catch(() => undefined);
      return copy;
    });
  }

  return {
    get: (source) => flight.run(`${source.storeId}/${source.sha256}/${source.width}/${source.contentType}`, () => make(source)),
  };
}
