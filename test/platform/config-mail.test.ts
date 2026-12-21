// The mail transport and the indexing switch in the settings (trial deploy). A bad value stops the program before it opens a
// port, and the message names the variable and never its value (the key is a secret).
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';

const HTTP = { MAIL_TRANSPORT: 'http', MAIL_URL: 'https://mail.example.com/v1/send', MAIL_KEY: 'a-secret-key-9f2', MAIL_FROM: 'no-reply@arabfy.sawiha.net' };

describe('MAIL_TRANSPORT', () => {
  it('is log by default and needs nothing else', () => {
    expect(loadConfig({}).mail).toEqual({ transport: 'log' });
    expect(loadConfig({ MAIL_TRANSPORT: 'log', MAIL_URL: 'http://ignored' }).mail).toEqual({ transport: 'log' });
  });

  it('takes http with its url, key and sender', () => {
    expect(loadConfig(HTTP).mail).toEqual({ transport: 'http', url: 'https://mail.example.com/v1/send', key: 'a-secret-key-9f2', from: 'no-reply@arabfy.sawiha.net' });
  });

  it('refuses a missing variable, in production too, naming it', () => {
    for (const name of ['MAIL_URL', 'MAIL_KEY', 'MAIL_FROM'] as const) {
      const env: Record<string, string> = { ...HTTP, NODE_ENV: 'production', SOURCE_SALT: 'a-long-enough-secret-salt' };
      delete env[name];
      expect(() => loadConfig(env)).toThrow(new RegExp(`${name} is required`, 'u'));
    }
  });

  it('refuses a url that is not https, or that carries userinfo, a fragment or a control character', () => {
    for (const url of ['http://mail.example.com/send', 'ftp://mail.example.com', 'https://user:pw@mail.example.com/send', 'https://user@mail.example.com/', 'https://mail.example.com/#x', 'not a url', 'https://mail.example.com/a\r\nb']) {
      expect(() => loadConfig({ ...HTTP, MAIL_URL: url }), url).toThrow(/MAIL_URL/u);
    }
  });

  it('refuses a sender that is not a single mailbox, and a key that could split a header', () => {
    for (const from of ['a@b.co, c@d.co', 'Arabfy <a@b.co>', 'a@b.co\r\nBcc: x@y.co', 'nobody', ' a@b.co']) {
      expect(() => loadConfig({ ...HTTP, MAIL_FROM: from }), from).toThrow(/MAIL_FROM/u);
    }
    for (const key of ['k\r\nX-Evil: 1', ' padded', 'k'.repeat(5000)]) expect(() => loadConfig({ ...HTTP, MAIL_KEY: key })).toThrow(/MAIL_KEY/u);
  });

  it('never repeats the key in an error', () => {
    for (const bad of [{ MAIL_URL: 'http://x.example.com' }, { MAIL_FROM: 'bad' }]) {
      try {
        loadConfig({ ...HTTP, ...bad });
        expect.unreachable();
      } catch (error) {
        expect(error instanceof Error ? error.message : '').not.toContain('a-secret-key-9f2');
      }
    }
  });

  it('refuses an unknown transport', () => {
    expect(() => loadConfig({ MAIL_TRANSPORT: 'smtp' })).toThrow(/MAIL_TRANSPORT/u);
  });
});

describe('INDEXING', () => {
  it('is on by default, and off when the trial says so', () => {
    expect(loadConfig({}).indexing).toBe('on');
    expect(loadConfig({ INDEXING: 'off' }).indexing).toBe('off');
    expect(() => loadConfig({ INDEXING: 'maybe' })).toThrow(/INDEXING/u);
  });
});
