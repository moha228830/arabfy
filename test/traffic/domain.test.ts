// The rules of the visit counting that need no database (spec 18.11): the visitor's hash, the bots, the device class,
// the source of a session and the cleaning of what a page sends.
import { describe, expect, it } from 'vitest';
import { periodOf } from '../../src/modules/traffic/index.ts';
import { BOT_PATTERNS, deviceOf, isBot } from '../../src/modules/traffic/domain/agents.ts';
import { cleanHost, cleanUtm, parseBeacon, UTM_MAX } from '../../src/modules/traffic/domain/hit.ts';
import { PAID_MEDIUMS, SEARCH_HOSTS, SOCIAL_HOSTS, SOCIAL_NAMES, sourceOf, type SourceFacts } from '../../src/modules/traffic/domain/sources.ts';
import { dayOf, visitorHash } from '../../src/modules/traffic/domain/visitor.ts';

export const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

describe('the visitor hash (TRF-1)', () => {
  const salt = Buffer.alloc(32, 1);
  const store = '11111111-1111-4111-8111-111111111111';

  it('is the same for the same salt, store, address and browser', () => {
    expect(visitorHash(salt, store, '203.0.113.5', BROWSER)).toEqual(visitorHash(salt, store, '203.0.113.5', BROWSER));
    expect(visitorHash(salt, store, '203.0.113.5', BROWSER)).toHaveLength(16);
  });

  it('differs with another salt (another day), store, address or browser', () => {
    const one = visitorHash(salt, store, '203.0.113.5', BROWSER).toString('hex');
    for (const other of [
      visitorHash(Buffer.alloc(32, 2), store, '203.0.113.5', BROWSER),
      visitorHash(salt, '22222222-2222-4222-8222-222222222222', '203.0.113.5', BROWSER),
      visitorHash(salt, store, '203.0.113.6', BROWSER),
      visitorHash(salt, store, '203.0.113.5', `${BROWSER} `),
    ]) expect(other.toString('hex')).not.toBe(one);
  });

  it('takes the day in UTC', () => {
    expect(dayOf(new Date('2030-03-01T23:59:59Z'))).toBe('2030-03-01');
    expect(dayOf(new Date('2030-03-02T00:00:00Z'))).toBe('2030-03-02');
  });
});

const AGENTS = [
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  'Mozilla/5.0 (compatible; bingbot/2.0)',
  'facebookexternalhit/1.1',
  'WhatsApp/2.23.1',
  'TelegramBot (like TwitterBot)',
  'curl/8.5.0',
  'python-requests/2.32',
  'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/131.0',
  'UptimeRobot/2.0',
  'Mozilla/5.0 (compatible; AhrefsBot/7.0)',
  '',
];

describe('bots and devices (TRF-2, TRF-3)', () => {
  it('knows every kind of bot in its list and lets a browser through', () => {
    for (const agent of AGENTS) expect(isBot(agent), agent).toBe(true);
    expect(isBot(BROWSER)).toBe(false);
    expect(isBot('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1 Mobile/15E148 Safari/604.1')).toBe(false);
    for (const pattern of BOT_PATTERNS) expect(AGENTS.some((agent) => pattern.test(agent)) || pattern.source.includes('monitor') || pattern.source.includes('crawl'), pattern.source).toBe(true);
  });

  it('keeps only the class of the device', () => {
    expect(deviceOf(BROWSER)).toBe('desktop');
    expect(deviceOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148')).toBe('mobile');
    expect(deviceOf('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131 Mobile Safari/537.36')).toBe('mobile');
    expect(deviceOf('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('tablet');
    expect(deviceOf('Mozilla/5.0 (Linux; Android 14; SM-X700) Chrome/131 Safari/537.36')).toBe('tablet');
  });
});

const facts = (over: Partial<SourceFacts>): SourceFacts => ({ referrerHost: '', ownHost: 'shop.arabfy.store', utmSource: '', utmMedium: '', ...over });

describe('the source of a session (TRF-5)', () => {
  it.each(SEARCH_HOSTS)('search: %s', (entry) => {
    const host = entry.endsWith('.') ? `${entry}com` : entry;
    expect(sourceOf(facts({ referrerHost: host }))).toBe('search');
    expect(sourceOf(facts({ referrerHost: `www2.${host}` }))).toBe('search');
  });

  it.each(SOCIAL_HOSTS)('social: %s', (host) => {
    expect(sourceOf(facts({ referrerHost: host }))).toBe('social');
    expect(sourceOf(facts({ referrerHost: `l.${host}` }))).toBe('social');
  });

  it.each(SOCIAL_NAMES)('social with no referrer, from utm_source=%s', (name) => {
    expect(sourceOf(facts({ utmSource: name }))).toBe('social');
  });

  it.each(PAID_MEDIUMS)('paid: utm_medium=%s, whatever the referrer', (medium) => {
    expect(sourceOf(facts({ utmMedium: medium, referrerHost: 'facebook.com' }))).toBe('paid');
  });

  it('email, referral and direct', () => {
    expect(sourceOf(facts({ utmMedium: 'email', referrerHost: 'google.com' }))).toBe('email');
    expect(sourceOf(facts({ utmSource: 'newsletter' }))).toBe('email');
    expect(sourceOf(facts({ referrerHost: 'blog.example.net' }))).toBe('referral');
    expect(sourceOf(facts({ referrerHost: 'shop.arabfy.store' }))).toBe('direct');
    expect(sourceOf(facts({}))).toBe('direct');
  });

  it('does not take a name that only looks like one of the hosts', () => {
    expect(sourceOf(facts({ referrerHost: 'notgoogle.com' }))).toBe('referral');
    expect(sourceOf(facts({ referrerHost: 'google.com.evil.example' }))).toBe('referral');
    expect(sourceOf(facts({ referrerHost: 'x.com.evil.example' }))).toBe('referral');
    expect(sourceOf(facts({ referrerHost: 'www.google.com.eg' }))).toBe('search');
  });
});

describe('what a page may send (TRF-6)', () => {
  it('cuts a UTM value and drops what is not a safe character', () => {
    expect(Array.from(cleanUtm('a'.repeat(500)))).toHaveLength(UTM_MAX);
    expect(cleanUtm('<script>alert(1)</script>')).toBe('script alert 1 script');
    expect(cleanUtm('someone@example.com')).toBe('someone example.com');
    expect(cleanUtm('عرض_رمضان 2030')).toBe('عرض_رمضان 2030');
    expect(cleanUtm('a\tb\nc')).toBe('a b c');
    expect(cleanUtm(12)).toBe('');
  });

  it('keeps only a host name', () => {
    expect(cleanHost('WWW.Google.com.')).toBe('google.com');
    expect(cleanHost('https://google.com/search?q=x')).toBe('');
    expect(cleanHost('user@host')).toBe('');
    expect(cleanHost(`${'a'.repeat(200)}.com`)).toBe('');
  });

  it('reads only its own fields', () => {
    const beacon = parseBeacon(JSON.stringify({ p: 'product', i: '11111111-1111-4111-8111-111111111111', r: 'google.com', s: 'Ads', m: 'CPC', c: 'Sale', url: 'https://x/secret', ip: '1.2.3.4' }));
    expect(beacon).toEqual({ page: 'product', subjectId: '11111111-1111-4111-8111-111111111111', referrerHost: 'google.com', utmSource: 'ads', utmMedium: 'cpc', utmCampaign: 'Sale' });
    expect(parseBeacon('{"p":"checkout"}')).toBeUndefined();
    expect(parseBeacon('not json')).toBeUndefined();
    expect(parseBeacon(`{"p":"home","c":"${'x'.repeat(3000)}"}`)).toBeUndefined();
    expect(parseBeacon('{"p":"home","i":"1; DROP"}')?.subjectId).toBeUndefined();
  });

  it('asks for a sensible period', () => {
    const now = new Date('2030-03-10T22:30:00Z');
    expect(periodOf({}, 'Asia/Riyadh', now)).toEqual({ from: '2030-02-10', to: '2030-03-11', grain: 'day' });
    expect(() => periodOf({ from: '2030-03-02', to: '2030-03-01' }, 'UTC', now)).toThrow();
    expect(() => periodOf({ from: '2028-01-01', to: '2030-03-01' }, 'UTC', now)).toThrow();
    expect(() => periodOf({ from: '2030-02-31' }, 'UTC', now)).toThrow();
    expect(() => periodOf({ grain: 'year' }, 'UTC', now)).toThrow();
  });
});
