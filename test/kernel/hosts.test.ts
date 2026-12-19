import { describe, expect, it } from 'vitest';
import { classifyHost, normalizeHostHeader } from '../../src/kernel/http/hosts.ts';
import type { HostConfig } from '../../src/kernel/http/hosts.ts';

const config: HostConfig = { platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' };
const token = '0123456789abcdef0123'; // gitleaks:allow (fake preview token)

describe('classifyHost (spec §4.2)', () => {
  it('classifies the platform host', () => {
    expect(classifyHost('arabfy.localhost', config)).toEqual({ kind: 'platform' });
  });

  it('classifies the admin host', () => {
    expect(classifyHost('admin.arabfy.localhost', config)).toEqual({ kind: 'admin' });
  });

  it('classifies a store host', () => {
    expect(classifyHost('shopa.stores.localhost', config)).toEqual({ kind: 'store', subdomain: 'shopa' });
    expect(classifyHost('shop-a1.stores.localhost', config)).toEqual({ kind: 'store', subdomain: 'shop-a1' });
  });

  it('classifies the checkout and media hosts', () => {
    expect(classifyHost('checkout.stores.localhost', config)).toEqual({ kind: 'checkout' });
    expect(classifyHost('media.stores.localhost', config)).toEqual({ kind: 'media' });
  });

  it('parses a preview host before looking up any store (THM-23)', () => {
    expect(classifyHost(`${token}--shopa.stores.localhost`, config)).toEqual({
      kind: 'preview',
      token,
      subdomain: 'shopa',
    });
    expect(classifyHost(`${token}--shop-a.stores.localhost`, config)).toEqual({
      kind: 'preview',
      token,
      subdomain: 'shop-a',
    });
  });

  it.each([
    ['token too short', `0123456789abcdef012--shopa.stores.localhost`],
    ['token too long', `0123456789abcdef01234--shopa.stores.localhost`],
    ['token not hex', `0123456789abcdefghij--shopa.stores.localhost`],
    ['token uppercase', `0123456789ABCDEF0123--shopa.stores.localhost`],
    ['extra double hyphen', `${token}--shop--a.stores.localhost`],
    ['triple hyphen', `${token}---shopa.stores.localhost`],
    ['empty store name', `${token}--.stores.localhost`],
    ['store name too short', `${token}--ab.stores.localhost`],
    ['reserved store name', `${token}--admin.stores.localhost`],
    ['two tokens', `${token}--${token}--shopa.stores.localhost`],
    ['no token', `--shopa.stores.localhost`],
    ['store name with hyphen edge', `${token}--shopa-.stores.localhost`],
  ])('treats a malformed preview host as unknown: %s', (_label, host) => {
    expect(classifyHost(host, config)).toEqual({ kind: 'unknown' });
  });

  it.each([
    'localhost',
    'stores.localhost',
    'evil.localhost',
    'a.b.stores.localhost',
    'x.admin.arabfy.localhost',
    'www.arabfy.localhost',
    'arabfy.localhost.evil.com',
    'shopa.stores.localhost.evil.com',
    'xstores.localhost',
    'shopa-.stores.localhost',
    'ab.stores.localhost',
    'a--b.stores.localhost',
    'admin.stores.localhost',
    'api.stores.localhost',
    '.stores.localhost',
    '',
    'SHOPA.stores.localhost',
    'shopa.stores.localhost:3000',
    'shopa.stores.localhost.',
  ])('treats %j as unknown', (host) => {
    expect(classifyHost(host, config)).toEqual({ kind: 'unknown' });
  });
});

describe('normalizeHostHeader', () => {
  it('lowercases, strips the port and a trailing dot', () => {
    expect(normalizeHostHeader('ShopA.Stores.localhost:3000')).toBe('shopa.stores.localhost');
    expect(normalizeHostHeader('arabfy.localhost.')).toBe('arabfy.localhost');
    expect(normalizeHostHeader('arabfy.localhost')).toBe('arabfy.localhost');
  });

  it('returns an empty string for a missing or odd header', () => {
    expect(normalizeHostHeader(undefined)).toBe('');
    expect(normalizeHostHeader('')).toBe('');
    expect(normalizeHostHeader('[::1]:3000')).toBe('');
    expect(normalizeHostHeader('a b')).toBe('');
  });
});
