// Where a session came from (spec 18.11, TRF-5): one of six, from the landing page's UTM values and the host that sent
// the visitor. The hosts are data: add a line and a test case.

export const SOURCES = ['direct', 'search', 'social', 'email', 'paid', 'referral'] as const;
export type Source = (typeof SOURCES)[number];

/** A host, or any host under it. A name ending in `.` matches any country domain (`google.` matches google.com.eg). */
export const SEARCH_HOSTS: readonly string[] = ['google.', 'bing.com', 'yandex.', 'duckduckgo.com', 'search.yahoo.com', 'yahoo.com', 'baidu.com', 'ecosia.org', 'search.brave.com', 'ask.com'];
export const SOCIAL_HOSTS: readonly string[] = ['facebook.com', 'fb.com', 'fb.me', 'messenger.com', 'instagram.com', 'tiktok.com', 'snapchat.com', 'twitter.com', 'x.com', 't.co', 'whatsapp.com', 'wa.me', 'telegram.org', 't.me', 'youtube.com', 'youtu.be', 'linkedin.com', 'lnkd.in', 'pinterest.com', 'reddit.com', 'threads.net'];
/** UTM values that name a social network, for the in-app browsers that send no referrer. */
export const SOCIAL_NAMES: readonly string[] = ['facebook', 'fb', 'instagram', 'ig', 'tiktok', 'snapchat', 'twitter', 'x', 'whatsapp', 'telegram', 'youtube', 'linkedin', 'pinterest', 'threads', 'social'];
export const PAID_MEDIUMS: readonly string[] = ['cpc', 'ppc', 'paid', 'cpm', 'paidsearch', 'paid_search', 'paid-search', 'paidsocial', 'paid_social', 'paid-social', 'display', 'ads', 'banner'];

export function hostMatches(host: string, entry: string): boolean {
  if (entry.endsWith('.')) {
    // `google.com.eg`, `www.google.de`: the name is a whole label, followed only by the domain.
    return new RegExp(`(^|\\.)${entry.replace('.', '\\.')}[a-z]{2,3}(\\.[a-z]{2})?$`, 'u').test(host);
  }
  return host === entry || host.endsWith(`.${entry}`);
}

export interface SourceFacts {
  /** The referring host, lower case; '' for none. */
  readonly referrerHost: string;
  /** The store's own host: a referrer of its own is no source. */
  readonly ownHost: string;
  readonly utmSource: string;
  readonly utmMedium: string;
}

export function sourceOf(facts: SourceFacts): Source {
  const { utmMedium: medium, utmSource: source } = facts;
  if (PAID_MEDIUMS.includes(medium)) return 'paid';
  if (medium === 'email' || medium === 'e-mail' || source === 'email' || source === 'newsletter') return 'email';
  const host = facts.referrerHost === facts.ownHost ? '' : facts.referrerHost;
  if (SEARCH_HOSTS.some((entry) => hostMatches(host, entry))) return 'search';
  if (SOCIAL_HOSTS.some((entry) => hostMatches(host, entry))) return 'social';
  if (host !== '') return 'referral';
  if (medium === 'social' || SOCIAL_NAMES.includes(source)) return 'social';
  return 'direct';
}
