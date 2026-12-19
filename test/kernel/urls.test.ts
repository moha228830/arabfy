import { describe, expect, it } from 'vitest';
import { adminOrigin, checkoutOrigin, mediaOrigin, platformOrigin, previewOrigin, storeOrigin } from '../../src/kernel/http/urls.ts';
import { classifyHost } from '../../src/kernel/http/hosts.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';

const dev: UrlConfig = { scheme: 'http', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost', port: 3000 };
const prod: UrlConfig = { scheme: 'https', platformDomain: 'example.com', storesDomain: 'example.store' };
const token = '0123456789abcdef0123'; // gitleaks:allow (fake preview token)
const hostOf = (origin: string): string => new URL(origin).hostname;

describe('origin builders', () => {
  it('build local origins with scheme and port from the config', () => {
    expect(platformOrigin(dev)).toBe('http://arabfy.localhost:3000');
    expect(adminOrigin(dev)).toBe('http://admin.arabfy.localhost:3000');
    expect(storeOrigin(dev, 'shopa')).toBe('http://shopa.stores.localhost:3000');
    expect(previewOrigin(dev, token, 'shopa')).toBe(`http://${token}--shopa.stores.localhost:3000`);
    expect(checkoutOrigin(dev)).toBe('http://checkout.stores.localhost:3000');
    expect(mediaOrigin(dev)).toBe('http://media.stores.localhost:3000');
  });

  it('build deployed origins without a port', () => {
    expect(platformOrigin(prod)).toBe('https://example.com');
    expect(storeOrigin(prod, 'shopa')).toBe('https://shopa.example.store');
  });

  it('drops the default port of the scheme', () => {
    expect(platformOrigin({ ...prod, port: 443 })).toBe('https://example.com');
    expect(platformOrigin({ ...dev, port: 80 })).toBe('http://arabfy.localhost');
  });

  it('round-trips through the host classifier', () => {
    expect(classifyHost(hostOf(storeOrigin(dev, 'shopa')), dev)).toEqual({ kind: 'store', subdomain: 'shopa' });
    expect(classifyHost(hostOf(previewOrigin(dev, token, 'shopa')), dev)).toEqual({ kind: 'preview', token, subdomain: 'shopa' });
    expect(classifyHost(hostOf(adminOrigin(dev)), dev)).toEqual({ kind: 'admin' });
    expect(classifyHost(hostOf(checkoutOrigin(dev)), dev)).toEqual({ kind: 'checkout' });
  });

  it('refuses a store name or token that would not classify back', () => {
    expect(() => storeOrigin(dev, 'a--b')).toThrow();
    expect(() => storeOrigin(dev, 'admin')).toThrow();
    expect(() => previewOrigin(dev, 'short', 'shopa')).toThrow();
  });
});
