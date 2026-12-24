// The keys of store secrets (spec 18.1, SEC-16) come from the settings: both names or neither, a bad list stops the
// program at start, and the error never carries a key.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';

const KEY = randomBytes(32).toString('base64');

describe('SECRETS_KEYS and SECRETS_ACTIVE_KEY_ID', () => {
  it('are absent in production until given, and a public development key stands in elsewhere', () => {
    expect(loadConfig({ NODE_ENV: 'production', SOURCE_SALT: 'a-production-salt-of-16-chars', PUBLIC_SCHEME: 'https' }).secrets).toBeUndefined();
    expect(loadConfig({}).secrets?.activeId).toBe('development');
  });

  it('give a keyring whose active key seals', () => {
    const config = loadConfig({ SECRETS_KEYS: `k1:${KEY}`, SECRETS_ACTIVE_KEY_ID: 'k1' });
    expect(config.secrets?.activeId).toBe('k1');
  });

  it('refuse one name without the other, and a list that does not parse, without printing the key', () => {
    for (const env of [{ SECRETS_KEYS: `k1:${KEY}` }, { SECRETS_ACTIVE_KEY_ID: 'k1' }, { SECRETS_KEYS: `k1:${KEY}`, SECRETS_ACTIVE_KEY_ID: 'k2' }, { SECRETS_KEYS: `k1:${KEY.slice(4)}`, SECRETS_ACTIVE_KEY_ID: 'k1' }]) {
      let message = '';
      try {
        loadConfig(env);
      } catch (error) {
        message = String(error);
      }
      expect(message, JSON.stringify(Object.keys(env))).toMatch(/invalid configuration/u);
      expect(message).not.toContain(KEY);
    }
  });
});
