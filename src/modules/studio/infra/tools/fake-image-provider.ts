// A fake image provider for tests: scripted outcomes, a record of every call,
// and real picture bytes (the smallest valid headers) so the door's byte-level
// judgement is exercised for real. No key, no network.
import { ImageProviderError, type ImageFormat, type ImageProvider, type ProviderImage, type ProviderImageRequest } from '../../application/tools/index.ts';

/** A 1x1 PNG. */
export function pngBytes(): Uint8Array {
  return Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
}

/** The start of a JPEG: the signature the door reads, followed by filler. */
export function jpegBytes(): Uint8Array {
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
}

/** The start of a WebP: RIFF, a length, WEBP, filler. */
export function webpBytes(): Uint8Array {
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from([0x1a, 0, 0, 0]), Buffer.from('WEBPVP8 ', 'latin1'), Buffer.alloc(16)]);
}

const BY_FORMAT: Readonly<Record<ImageFormat, () => Uint8Array>> = { png: pngBytes, jpeg: jpegBytes, webp: webpBytes };

export type FakeOutcome =
  | { readonly image: Uint8Array; readonly costMicroUsd?: bigint }
  | { readonly error: Error }
  /** Never answers until the deadline passes, as a provider that has gone quiet. */
  | 'hang';

export interface FakeImageProvider extends ImageProvider {
  formats: ImageFormat[];
  /** What the provider was asked, in order. */
  readonly calls: ProviderImageRequest[];
  /** What a normal answer costs. */
  costMicroUsd: bigint;
  /** Runs when a call arrives, before it is answered. */
  onCall: ((request: ProviderImageRequest) => Promise<void>) | undefined;
  /** The outcomes of the next calls, in order; later calls get a normal picture. */
  script(...outcomes: FakeOutcome[]): void;
  reset(): void;
}

export function createFakeImageProvider(): FakeImageProvider {
  let queue: FakeOutcome[] = [];
  const provider: FakeImageProvider = {
    formats: ['png', 'jpeg'],
    calls: [],
    costMicroUsd: 3000n,
    onCall: undefined,
    script(...outcomes) {
      queue = [...outcomes];
    },
    reset() {
      queue = [];
      provider.calls.length = 0;
      provider.formats = ['png', 'jpeg'];
      provider.costMicroUsd = 3000n;
      provider.onCall = undefined;
    },
    async generate(request, signal): Promise<ProviderImage> {
      provider.calls.push(request);
      await provider.onCall?.(request);
      const next = queue.shift();
      if (next === 'hang') {
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => { resolve(); }, { once: true });
        });
        throw new ImageProviderError('timeout', 'The fake provider went quiet.');
      }
      if (next !== undefined && 'error' in next) throw next.error;
      return { bytes: next?.image ?? BY_FORMAT[request.format](), costMicroUsd: next?.costMicroUsd ?? provider.costMicroUsd };
    },
  };
  return provider;
}
