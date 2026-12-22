// What the gate's browser can reach (spec §11.5 b7): the page under test, its
// theme assets and the sample media, all served from memory on one fixed
// origin. Every other request is aborted and recorded as a violation: the
// browser has no way out even if the container around it had one.
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { BrowserContext, Route } from 'playwright';
import type { BrowserRun } from '../../application/gate/types.ts';
import { PLATFORM_FONTS_PREFIX, type PlatformFonts } from '../../application/platform-fonts.ts';
import { PLATFORM_FONTS_DIR, createPlatformFonts } from '../fonts/platform-fonts.ts';
import { LIMITS } from '../../domain/contract.ts';
import { GATE_CSP, GATE_ORIGIN } from './csp.ts';

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.woff2': 'font/woff2',
};

const contentType = (path: string): string => CONTENT_TYPES[path.slice(path.lastIndexOf('.')).toLowerCase()] ?? 'application/octet-stream';

export interface ServeState {
  /** Requests that tried to leave the gate origin. */
  readonly violations: string[];
}

/**
 * One store's media library as a page of that store would reach it (a look, spec 11.8): the pictures of its products, its logo and
 * its library, which live on the media host. The browser still has no way out: a request to the media origin is answered from
 * `read` (bytes from the platform's own storage, never fetched) and only for a path of THIS store; anything else is aborted.
 */
export interface ServeMedia {
  /** The media host's origin, as the store's pages print it in an image address. */
  readonly origin: string;
  readonly storeId: string;
  readonly read: (storeId: string, mediaId: string) => Promise<{ readonly bytes: Uint8Array; readonly contentType: string } | undefined>;
}

const MEDIA_PATH = /^\/([0-9a-f-]{36})\/([0-9a-f-]{36})\.(?:png|jpg|webp|avif)$/iu;

export interface ServeOptions {
  readonly run: BrowserRun;
  readonly mediaDir: string;
  /** The platform's own fonts, served at `/_fonts/` exactly as a store address serves them. */
  readonly fonts?: PlatformFonts;
  readonly path: string;
  readonly html: string;
  /** Absent (the gate): the media host is out of reach like every other. */
  readonly media?: ServeMedia;
  /** The document's policy; the gate's own unless a look widens `img-src` to its media origin. */
  readonly csp?: string;
}

const defaultFonts = createPlatformFonts({ dir: PLATFORM_FONTS_DIR });

const documentHeaders = (options: ServeOptions): Record<string, string> => ({ 'content-type': 'text/html; charset=utf-8', 'content-security-policy': options.csp ?? GATE_CSP, 'x-content-type-options': 'nosniff' });

function decoded(path: string): string | undefined {
  try {
    return decodeURIComponent(path);
  } catch {
    return undefined;
  }
}

async function asset(options: ServeOptions, pathname: string): Promise<{ body: Buffer | string; type: string } | undefined> {
  const prefix = options.run.assetPrefix;
  const name = pathname.startsWith(prefix) ? decoded(pathname.slice(prefix.length)) : undefined;
  if (name === undefined || name === '' || name.includes('..') || name.includes('/')) return undefined;
  const path = `assets/${name}`;
  const text = Object.hasOwn(options.run.files, path) ? options.run.files[path] : undefined;
  if (text !== undefined) return { body: text, type: contentType(path) };
  const bytes = await options.run.readBinary(path);
  return bytes === undefined ? undefined : { body: Buffer.from(bytes), type: contentType(path) };
}

async function sampleMedia(options: ServeOptions, pathname: string): Promise<Buffer | undefined> {
  const name = decoded(pathname.slice('/sample-media/'.length));
  if (name === undefined || !/^[a-z0-9-]+\.png$/u.test(name)) return undefined;
  try {
    return await readFile(join(options.mediaDir, basename(name)));
  } catch {
    return undefined;
  }
}

/** A picture of this store, by its address; the store in the address must be the page's own, and the bytes within the theme's picture limit. */
async function storeMedia(media: ServeMedia, pathname: string): Promise<{ bytes: Uint8Array; contentType: string } | undefined> {
  const [, storeId, mediaId] = MEDIA_PATH.exec(pathname) ?? [];
  if (storeId === undefined || mediaId === undefined || storeId !== media.storeId) return undefined;
  try {
    const found = await media.read(storeId, mediaId);
    return found !== undefined && found.bytes.byteLength <= LIMITS.imageFileBytes ? found : undefined;
  } catch {
    return undefined;
  }
}

async function answer(route: Route, state: ServeState, options: ServeOptions): Promise<void> {
  const request = route.request();
  const url = new URL(request.url());
  if (options.media !== undefined && url.origin === options.media.origin && request.method() === 'GET') {
    const found = await storeMedia(options.media, url.pathname);
    if (found !== undefined) {
      await route.fulfill({ status: 200, headers: { 'content-type': found.contentType, 'x-content-type-options': 'nosniff' }, body: Buffer.from(found.bytes) });
      return;
    }
  }
  if (url.origin !== GATE_ORIGIN) {
    state.violations.push(`${request.method()} ${request.url().slice(0, 200)} (${request.resourceType()})`);
    await route.abort('blockedbyclient');
    return;
  }
  if (request.method() === 'POST') {
    await route.fulfill({ status: 200, headers: documentHeaders(options), body: '<!doctype html><title>received</title>' });
    return;
  }
  if (request.isNavigationRequest() && `${url.pathname}${url.search}` === options.path) {
    await route.fulfill({ status: 200, headers: documentHeaders(options), body: options.html });
    return;
  }
  if (url.pathname.startsWith('/sample-media/')) {
    const body = await sampleMedia(options, url.pathname);
    if (body !== undefined) {
      await route.fulfill({ status: 200, headers: { 'content-type': 'image/png' }, body });
      return;
    }
  } else if (url.pathname.startsWith(PLATFORM_FONTS_PREFIX)) {
    const font = await (options.fonts ?? defaultFonts).read(url.pathname.slice(PLATFORM_FONTS_PREFIX.length));
    if (font !== undefined) {
      await route.fulfill({ status: 200, headers: { 'content-type': font.contentType, 'x-content-type-options': 'nosniff' }, body: font.body });
      return;
    }
  } else {
    const found = await asset(options, url.pathname);
    if (found !== undefined) {
      await route.fulfill({ status: 200, headers: { 'content-type': found.type, 'x-content-type-options': 'nosniff' }, body: found.body });
      return;
    }
  }
  await route.fulfill({ status: 404, headers: { 'content-type': 'text/plain' }, body: 'not found' });
}

export async function serveGate(context: BrowserContext, options: ServeOptions): Promise<ServeState> {
  const state: ServeState = { violations: [] };
  await context.route('**/*', async (route) => {
    try {
      await answer(route, state, options);
    } catch {
      await route.abort('failed').catch(() => undefined);
    }
  });
  return state;
}
