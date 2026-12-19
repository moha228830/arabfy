// The fal.ai image provider (spec §12.5): the only code that knows the key.
// Ported from nobel's src/platform/images.ts (FalImageGenerator) at origin/main:
// the endpoint, the request body, the per-shape sizes, the media-host allowlist
// and the bounded reads, now behind the ImageProvider port with typed errors.
// What changed: it throws ImageProviderError (kinds from spec §12.6) instead of
// returning Arabic text, it asks fal for the file format the caller named, and
// the cost is a configured number because fal's answer carries none.
//
// The key goes in one header of one request, to one endpoint. The picture is
// then fetched from fal's media domain WITHOUT the key. No error message
// carries the key, fal's body, or the text of a network error.
import {
  ImageProviderError,
  type ImageFormat,
  type ImageProvider,
  type ProviderImage,
  type ProviderImageRequest,
} from '../../application/tools/index.ts';
import type { ImageShape } from '../../domain/tools.ts';

const DEFAULT_ENDPOINT = 'https://fal.run/fal-ai/flux/schnell';
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_PROVIDER_JSON_BYTES = 256 * 1024;
const DEFAULT_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** fal bills flux/schnell at 0.003 USD per megapixel, rounded up; every size below is one megapixel or less. */
const DEFAULT_COST_MICRO_USD = 3000n;

/**
 * Where fal serves a result from: its own media domain, or one label under it.
 * One label only, anchored at both ends, so `evilfal.media`, `fal.media.example.test` and `a.b.fal.media` stay out.
 */
const MEDIA_HOST = /^(?:[a-z0-9-]+\.)?fal\.media$/u;

/** nobel's finding: 1024x1024 crosses one megapixel and bills double, so square is 992x992. */
const SIZE_BY_SHAPE: Readonly<Record<ImageShape, string | { readonly width: number; readonly height: number }>> = {
  square: { width: 992, height: 992 },
  portrait: 'portrait_4_3',
  landscape: 'landscape_4_3',
  wide: 'landscape_16_9',
};

/** Diffusion models draw Arabic script as noise, and a store builder asks for text in pictures constantly. */
const NO_TEXT_SUFFIX = ', photography, no text, no letters, no writing, no watermark, no logo, no captions';

const OUTPUT_FORMAT: Readonly<Partial<Record<ImageFormat, 'jpeg' | 'png'>>> = { png: 'png', jpeg: 'jpeg' };

export interface FalImageProviderOptions {
  readonly apiKey: string;
  readonly endpoint?: string;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly costMicroUsd?: bigint;
  /** Injected in tests; defaults to the global. */
  readonly fetch?: typeof fetch;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function statusError(status: number): ImageProviderError {
  if (status === 429) return new ImageProviderError('rate_limited', 'The image provider is rate limiting requests.', { retryable: true, status });
  if (status === 401 || status === 403) return new ImageProviderError('auth', 'The image provider refused the credentials.', { status });
  if (status === 400 || status === 422) return new ImageProviderError('bad_request', 'The image provider refused the request.', { status });
  if (status >= 500) return new ImageProviderError('unavailable', 'The image provider is unavailable.', { retryable: true, status });
  return new ImageProviderError('unknown', 'The image provider answered unexpectedly.', { status });
}

function mediaUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 4096) throw new ImageProviderError('unknown', 'The image provider returned no usable picture address.');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ImageProviderError('unknown', 'The image provider returned an invalid picture address.');
  }
  if (url.protocol !== 'https:' || !MEDIA_HOST.test(url.hostname) || url.port !== '' || url.username !== '' || url.password !== '' || url.hash !== '') {
    throw new ImageProviderError('unknown', 'The image provider returned a picture address outside its media domain.');
  }
  return url.href;
}

async function boundedBytes(response: Response, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > limit)) {
    await response.body?.cancel().catch(() => undefined);
    throw new ImageProviderError('unknown', 'The image provider sent a response that is too large.');
  }
  if (response.body === null) throw new ImageProviderError('unknown', 'The image provider sent an empty response.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        throw new ImageProviderError('unknown', 'The image provider sent a response that is too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

function pictureAddress(body: Uint8Array): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    throw new ImageProviderError('unknown', 'The image provider answered with something unreadable.');
  }
  const images = isObject(parsed) ? parsed['images'] : undefined;
  if (!Array.isArray(images) || images.length !== 1) throw new ImageProviderError('unknown', 'The image provider did not return exactly one picture.');
  const first: unknown = images[0];
  return mediaUrl(isObject(first) ? first['url'] : undefined);
}

export function createFalImageProvider(options: FalImageProviderOptions): ImageProvider {
  const send = options.fetch ?? globalThis.fetch;
  const endpoint = options.endpoint ?? DEFAULT_ENDPOINT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_IMAGE_BYTES;

  /** One fetch, with every failure of the network typed and none of its text kept. */
  async function request(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
    try {
      return await send(url, { ...init, redirect: 'error', signal });
    } catch {
      if (signal.aborted) throw new ImageProviderError('timeout', 'The image provider did not answer in time.', { retryable: true });
      throw new ImageProviderError('unavailable', 'The image provider could not be reached.', { retryable: true });
    }
  }

  return {
    formats: ['png', 'jpeg'],
    async generate(wanted: ProviderImageRequest, caller: AbortSignal): Promise<ProviderImage> {
      const outputFormat = OUTPUT_FORMAT[wanted.format];
      if (outputFormat === undefined) throw new ImageProviderError('bad_request', `The image provider cannot make ${wanted.format} pictures.`);
      const signal = AbortSignal.any([caller, AbortSignal.timeout(timeoutMs)]);
      const made = await request(
        endpoint,
        {
          method: 'POST',
          headers: { authorization: `Key ${options.apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            prompt: `${wanted.prompt.trim()}${NO_TEXT_SUFFIX}`,
            image_size: SIZE_BY_SHAPE[wanted.shape],
            num_inference_steps: 4,
            num_images: 1,
            enable_safety_checker: true,
            output_format: outputFormat,
          }),
        },
        signal,
      );
      if (!made.ok) {
        await made.body?.cancel().catch(() => undefined);
        throw statusError(made.status);
      }
      const address = pictureAddress(await boundedBytes(made, MAX_PROVIDER_JSON_BYTES, signal));

      const download = await request(address, { method: 'GET' }, signal);
      if (!download.ok) {
        await download.body?.cancel().catch(() => undefined);
        throw statusError(download.status);
      }
      const type = download.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
      if (type === undefined || !type.startsWith('image/')) {
        await download.body?.cancel().catch(() => undefined);
        throw new ImageProviderError('unknown', 'The image provider sent something that is not a picture.');
      }
      let bytes: Uint8Array;
      try {
        bytes = await boundedBytes(download, maxBytes, signal);
      } catch (error) {
        if (error instanceof ImageProviderError) throw error;
        throw new ImageProviderError(signal.aborted ? 'timeout' : 'unavailable', 'The picture could not be downloaded.', { retryable: true });
      }
      if (bytes.byteLength === 0) throw new ImageProviderError('unknown', 'The image provider sent an empty picture.');
      return { bytes, costMicroUsd: options.costMicroUsd ?? DEFAULT_COST_MICRO_USD };
    },
  };
}
