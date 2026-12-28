// Classifies a request's Host into the kind of address it is (spec §4.2). Pure:
// no lookup of any store happens here. Anything ambiguous or malformed is
// `unknown`, which the HTTP edge answers with 404.

import { isValidSubdomain } from './subdomain.ts';

export interface HostConfig {
  readonly platformDomain: string;
  readonly storesDomain: string;
}

export type HostKind =
  | { readonly kind: 'platform' }
  | { readonly kind: 'admin' }
  | { readonly kind: 'store'; readonly subdomain: string }
  | { readonly kind: 'preview'; readonly token: string; readonly subdomain: string }
  | { readonly kind: 'checkout' }
  | { readonly kind: 'media' }
  | { readonly kind: 'unknown' };

const UNKNOWN: HostKind = { kind: 'unknown' };
const PREVIEW_TOKEN = /^[0-9a-f]{20}$/;
// Host names only: no port, no brackets, no spaces. Case is already folded.
const HOST_NAME = /^[a-z0-9.-]+$/;

// Turns a raw Host header into the form `classifyHost` expects: lowercase, no
// port, no trailing dot. A header that is not a plain host name becomes ''.
export function normalizeHostHeader(header: string | undefined): string {
  if (header === undefined) return '';
  let host = header.toLowerCase();
  const colon = host.lastIndexOf(':');
  if (colon !== -1) host = host.slice(0, colon);
  if (host.endsWith('.')) host = host.slice(0, -1);
  return HOST_NAME.test(host) ? host : '';
}

export function classifyHost(host: string, config: HostConfig): HostKind {
  if (host === config.platformDomain) return { kind: 'platform' };
  if (host === `admin.${config.platformDomain}`) return { kind: 'admin' };

  const suffix = `.${config.storesDomain}`;
  if (!host.endsWith(suffix)) return UNKNOWN;
  const label = host.slice(0, -suffix.length);
  // Exactly one label below the stores domain.
  if (label === '' || label.includes('.') || !HOST_NAME.test(label)) return UNKNOWN;

  if (label === 'checkout') return { kind: 'checkout' };
  if (label === 'media') return { kind: 'media' };

  const split = label.indexOf('--');
  if (split !== -1) return classifyPreview(label.slice(0, split), label.slice(split + 2));
  return isValidSubdomain(label) ? { kind: 'store', subdomain: label } : UNKNOWN;
}

// Before the first `--` is the token, after it the store name. A store name
// never holds `--` (spec §8), so a second one makes the host malformed.
function classifyPreview(token: string, subdomain: string): HostKind {
  if (!PREVIEW_TOKEN.test(token) || !isValidSubdomain(subdomain)) return UNKNOWN;
  return { kind: 'preview', token, subdomain };
}

/** The checkout host, with any port, as a route's host constraint: the one pattern every page of that host is matched by. */
export function checkoutHostPattern(config: Pick<HostConfig, 'storesDomain'>): RegExp {
  return new RegExp(`^checkout\\.${config.storesDomain.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(:\\d+)?$`, 'iu');
}
