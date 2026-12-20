// The salt of the service requests' source hash (spec 13.3): a public default in development, a secret in production.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';

describe('SOURCE_SALT', () => {
  it('has a development default and takes the given value', () => {
    expect(loadConfig({}).sourceSalt.length).toBeGreaterThanOrEqual(16);
    expect(loadConfig({ SOURCE_SALT: 'a-long-enough-secret-salt' }).sourceSalt).toBe('a-long-enough-secret-salt');
  });

  it('is required in production, and too short a value is refused', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/SOURCE_SALT is required in production/u);
    expect(loadConfig({ NODE_ENV: 'production', SOURCE_SALT: 'a-long-enough-secret-salt' }).sourceSalt).toBe('a-long-enough-secret-salt');
    expect(() => loadConfig({ SOURCE_SALT: 'short' })).toThrow(/invalid configuration/u);
  });
});
