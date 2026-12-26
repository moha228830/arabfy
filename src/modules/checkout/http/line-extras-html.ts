// What a shopper chose on a line, as the checkout page and the tracking page print it: the add-ons by name and the note.
// Names come from the catalog (or the order's copy of them); all of it is escaped.
import { esc, pick } from './pages-layout.ts';
import type { Language } from '../../../kernel/http/messages.ts';

interface Named {
  readonly nameAr: string;
  readonly nameEn: string;
}

export function lineExtrasHtml(language: Language, addons: readonly Named[] | undefined, note: string | undefined): string {
  const names = (addons ?? []).map((a) => pick(language, a.nameAr, a.nameEn)).filter((n) => n !== '');
  const parts = [names.length === 0 ? '' : `<span class="addons">${names.map(esc).join(' &middot; ')}</span>`, note === undefined || note === '' ? '' : `<span class="note">&ldquo;${esc(note)}&rdquo;</span>`].filter((p) => p !== '');
  return parts.length === 0 ? '' : `<br><span class="muted">${parts.join(' ')}</span>`;
}
