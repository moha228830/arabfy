// Absolute origins for each kind of host (spec §4.2). The scheme and port come
// from one config, so no code anywhere writes `https://` by hand.

import { isValidSubdomain } from './subdomain.ts';

export interface UrlConfig {
  readonly scheme: 'http' | 'https';
  readonly platformDomain: string;
  readonly storesDomain: string;
  readonly port?: number;
}

const PREVIEW_TOKEN = /^[0-9a-f]{20}$/;

function origin(config: UrlConfig, host: string): string {
  const defaultPort = config.scheme === 'https' ? 443 : 80;
  const port = config.port;
  const suffix = port === undefined || port === defaultPort ? '' : `:${port}`;
  return `${config.scheme}://${host}${suffix}`;
}

function checkedSubdomain(subdomain: string): string {
  if (!isValidSubdomain(subdomain)) throw new Error(`not a usable store subdomain: ${subdomain}`);
  return subdomain;
}

export function platformOrigin(config: UrlConfig): string {
  return origin(config, config.platformDomain);
}

export function adminOrigin(config: UrlConfig): string {
  return origin(config, `admin.${config.platformDomain}`);
}

export function storeOrigin(config: UrlConfig, subdomain: string): string {
  return origin(config, `${checkedSubdomain(subdomain)}.${config.storesDomain}`);
}

export function previewOrigin(config: UrlConfig, token: string, subdomain: string): string {
  if (!PREVIEW_TOKEN.test(token)) throw new Error('preview token must be 20 lowercase hex characters');
  return origin(config, `${token}--${checkedSubdomain(subdomain)}.${config.storesDomain}`);
}

export function checkoutOrigin(config: UrlConfig): string {
  return origin(config, `checkout.${config.storesDomain}`);
}

export function mediaOrigin(config: UrlConfig): string {
  return origin(config, `media.${config.storesDomain}`);
}
