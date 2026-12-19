// Passwords (spec section 8): argon2id, at least 10 characters, the common
// leaked ones refused. The hasher and the policy are tested without a database.
import { describe, expect, it } from 'vitest';
import { checkPassword, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../../src/modules/identity/domain/password-policy.ts';
import { createArgon2Hasher, DEFAULT_ARGON2 } from '../../src/modules/identity/infra/argon2-hasher.ts';

const cheap = createArgon2Hasher({ memoryKiB: 16, passes: 2, parallelism: 1 });

describe('the password policy', () => {
  it('needs at least 10 characters', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(10);
    expect(checkPassword('abcdefghi', 'a@example.com')).toBe('too_short');
    expect(checkPassword('qazwsxedcr', 'a@example.com')).toBeUndefined();
    expect(checkPassword('', 'a@example.com')).toBe('too_short');
  });

  it('counts characters, not bytes: ten Arabic letters are enough, nine are not', () => {
    expect(checkPassword('كلمةسريةطو', 'a@example.com')).toBeUndefined();
    expect(checkPassword('كلمةسريةط', 'a@example.com')).toBe('too_short');
  });

  it('refuses the common leaked passwords whatever their case', () => {
    for (const pw of ['password123', 'PASSWORD123', 'Qwertyuiop', '1234567890', 'iloveyou123', '0123456789', 'aaaaaaaaaa']) {
      expect(checkPassword(pw, 'a@example.com')).toBe('too_common');
    }
  });

  it('refuses a password that is the address', () => {
    expect(checkPassword('someone.long@example.com', 'someone.long@example.com')).toBe('same_as_email');
    expect(checkPassword('SOMEONE.long@example.com', 'someone.long@example.com')).toBe('same_as_email');
  });

  it('refuses an absurdly long password so hashing cannot be made expensive', () => {
    expect(checkPassword('x1'.repeat(MAX_PASSWORD_LENGTH), 'a@example.com')).toBe('too_long');
    expect(checkPassword('a-reasonable one 7'.repeat(5), 'a@example.com')).toBeUndefined();
  });

  it('accepts a passphrase with spaces', () => {
    expect(checkPassword('correct horse battery staple', 'a@example.com')).toBeUndefined();
  });
});

describe('the argon2id hasher', () => {
  it('writes a PHC string for argon2id with a salt of its own each time', async () => {
    const one = await cheap.hash('a long enough password');
    const two = await cheap.hash('a long enough password');
    expect(one).toMatch(/^\$argon2id\$v=19\$m=16,t=2,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/);
    expect(one).not.toBe(two);
    expect(one).not.toContain('a long enough password');
  });

  it('verifies the right password and only the right password', async () => {
    const stored = await cheap.hash('a long enough password');
    expect(await cheap.verify('a long enough password', stored)).toBe(true);
    expect(await cheap.verify('a long enough passwore', stored)).toBe(false);
    expect(await cheap.verify('', stored)).toBe(false);
  });

  it('handles Arabic and emoji passwords', async () => {
    const stored = await cheap.hash('كلمة سر طويلة 🔑');
    expect(await cheap.verify('كلمة سر طويلة 🔑', stored)).toBe(true);
    expect(await cheap.verify('كلمة سر طويلة', stored)).toBe(false);
  });

  it('verifies against the parameters written in the hash, not the hasher own', async () => {
    const stored = await cheap.hash('a long enough password');
    const other = createArgon2Hasher({ memoryKiB: 32, passes: 3, parallelism: 1 });
    expect(await other.verify('a long enough password', stored)).toBe(true);
  });

  it('answers false, never throws, for an absent or malformed or foreign hash', async () => {
    expect(await cheap.verify('whatever password', undefined)).toBe(false);
    for (const bad of ['', 'plain', '$argon2id$', '$argon2id$v=19$m=16,t=2,p=1$aaaa', '$argon2i$v=19$m=16,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2g', '$argon2id$v=19$m=x,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2g', '$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234']) {
      expect(await cheap.verify('whatever password', bad)).toBe(false);
    }
  });

  it('refuses stored parameters that would make verifying a way to exhaust the server', async () => {
    const huge = '$argon2id$v=19$m=4194304,t=2,p=1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g';
    expect(await cheap.verify('whatever password', huge)).toBe(false);
  });

  it('the default parameters are at least the OWASP minimum for argon2id', () => {
    expect(DEFAULT_ARGON2.memoryKiB).toBeGreaterThanOrEqual(19 * 1024);
    expect(DEFAULT_ARGON2.passes).toBeGreaterThanOrEqual(2);
    expect(DEFAULT_ARGON2.parallelism).toBeGreaterThanOrEqual(1);
  });

  it('works with the default parameters', async () => {
    const real = createArgon2Hasher();
    const stored = await real.hash('a long enough password');
    expect(stored.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(await real.verify('a long enough password', stored)).toBe(true);
  });

  it('spends the work of a verification even when there is no account', async () => {
    const real = createArgon2Hasher();
    const stored = await real.hash('a long enough password');
    const time = async (stored2: string | undefined): Promise<number> => {
      const t0 = performance.now();
      await real.verify('another password', stored2);
      return performance.now() - t0;
    };
    await time(stored); // warm up
    const present = await time(stored);
    const absent = await time(undefined);
    // Not a stopwatch test of equality: only that "absent" is not a free return.
    expect(absent).toBeGreaterThan(present / 4);
  });
});
