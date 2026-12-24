// Store subdomain rules (spec §8): 3-40 chars, lowercase latin letters, digits
// and hyphens, no leading or trailing hyphen, no `--` (a preview host splits on
// the first `--`, spec §4.2), and never a reserved name.

// Names that would collide with a platform host, a service, or a look-alike a
// shopper could mistake for one. Kept whole here, in one place (spec §8).
export const RESERVED_SUBDOMAINS: readonly string[] = [
  // Hosts the platform itself serves (spec §4.2).
  'admin',
  'checkout',
  'media',
  'preview',
  'app',
  'api',
  'www',
  'mail',
  'cdn',
  'static',
  'status',
  // Services and infrastructure.
  'assets',
  'files',
  'images',
  'img',
  'webhooks',
  'webhook',
  'smtp',
  'imap',
  'pop',
  'ftp',
  'sftp',
  'ssh',
  'ns1',
  'ns2',
  'dev',
  'staging',
  'stage',
  'test',
  'demo',
  'sandbox',
  'localhost',
  'internal',
  'root',
  'system',
  'platform',
  'arabfy',
  // Look-alikes of account and money pages.
  'account',
  'accounts',
  'auth',
  'login',
  'logout',
  'signin',
  'signup',
  'register',
  'oauth',
  'sso',
  'secure',
  'security',
  'billing',
  'payment',
  'payments',
  'pay',
  'dashboard',
  'panel',
  'console',
  'portal',
  'cart',
  'store',
  'stores',
  'shop',
  'help',
  'support',
  'docs',
  'blog',
  'news',
  'about',
  'contact',
  'abuse',
  'postmaster',
  'hostmaster',
  'webmaster',
];

const RESERVED: ReadonlySet<string> = new Set<string>(RESERVED_SUBDOMAINS);
const ALLOWED = /^[a-z0-9-]+$/;

export type SubdomainRejection =
  | 'length'
  | 'characters'
  | 'edge_hyphen'
  | 'double_hyphen'
  | 'reserved';

export type SubdomainCheck = { readonly ok: true } | { readonly ok: false; readonly reason: SubdomainRejection };

export function validateSubdomain(name: string): SubdomainCheck {
  if (name.length < 3 || name.length > 40) return { ok: false, reason: 'length' };
  if (!ALLOWED.test(name)) return { ok: false, reason: 'characters' };
  if (name.startsWith('-') || name.endsWith('-')) return { ok: false, reason: 'edge_hyphen' };
  if (name.includes('--')) return { ok: false, reason: 'double_hyphen' };
  if (RESERVED.has(name)) return { ok: false, reason: 'reserved' };
  return { ok: true };
}

export function isValidSubdomain(name: string): boolean {
  return validateSubdomain(name).ok;
}
