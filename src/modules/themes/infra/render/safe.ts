// Auto-escape support (spec §11.3): every output is escaped unless an engine
// filter marked it as HTML it built itself. The mark is a class the theme cannot
// construct, so no theme value can pass for safe HTML.

export class SafeHtml {
  readonly html: string;

  constructor(html: string) {
    this.html = html;
  }

  toString(): string {
    return this.html;
  }
}

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/gu, (ch) => ESCAPES[ch] ?? ch);
}

/** Like escapeHtml, but leaves an entity that is already there alone (`escape_once`). */
export function escapeOnce(text: string): string {
  return text.replace(/&(?!(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);)|[<>"']/giu, (ch) => ESCAPES[ch] ?? ch);
}

/** The string a value prints as, the way liquidjs prints it. */
export function stringifyValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map((item: unknown) => stringifyValue(item)).join('');
  if (typeof value === 'object' || typeof value === 'function') {
    // Only a value that brings its own toString prints; a plain object prints nothing.
    try {
      const custom: unknown = Reflect.get(value, 'toString');
      return typeof custom === 'function' && custom !== Object.prototype.toString ? String(Reflect.apply(custom, value, [])) : '';
    } catch {
      return '';
    }
  }
  return typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint' ? String(value) : '';
}

/** The engine-wide output escape: the only place a value becomes HTML. */
export function outputEscape(value: unknown): string {
  return value instanceof SafeHtml ? value.html : escapeHtml(stringifyValue(value));
}

function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** An address a theme may link to or load from: same-site paths, http(s), mailto and tel. */
export function safeUrl(url: string, allowContact: boolean): string | undefined {
  const trimmed = url.trim();
  if (trimmed === '' || hasControl(trimmed)) return undefined;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) return trimmed;
  if (trimmed.startsWith('#') || trimmed.startsWith('?')) return trimmed;
  if (/^https?:\/\//iu.test(trimmed)) return trimmed;
  if (allowContact && /^(?:mailto|tel):/iu.test(trimmed)) return trimmed;
  return undefined;
}
