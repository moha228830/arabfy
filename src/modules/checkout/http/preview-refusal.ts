// The checkout button on a preview address (spec 11.4.1): «هذه معاينة — لا يمكن إتمام طلب». A preview shows the
// merchant his draft on his real data, and the cart works there so he can try it, but an order from it would be
// a real order, a held stock and a spent coupon on a page nobody published. So the server refuses it, whatever the
// page's own button did: the form's target is this door, and this door answers the preview with a notice and nothing else.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { messageFor, pickLanguage, type Language, type MessageCatalog } from '../../../kernel/http/messages.ts';
import { languageChoice } from '../../../kernel/http/language.ts';
import { setStorefrontHeaders } from '../../../kernel/http/storefront-headers.ts';
import type { UrlConfig } from '../../../kernel/http/urls.ts';
import { fieldsOf } from './form-fields.ts';

/** The refusal's code: stable English for machines; the sentences are in messages.ts. */
export const PREVIEW_ONLY = 'checkout.preview_only';

const esc = (text: string): string => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');

/**
 * Who puts the preview bar on a page: the composition root, which knows the store a preview host belongs to and
 * the engine's bar (the themes module's). Absent in a program with no preview bar; the notice is then the page alone.
 */
export type PreviewBarFor = (input: { readonly subdomain: string; readonly language: Language }) => Promise<string | undefined>;

const WORDS = {
  ar: { heading: 'هذه معاينة', back: 'العودة إلى السلة' },
  en: { heading: 'This is a preview', back: 'Back to the cart' },
} as const satisfies Record<Language, unknown>;

// The page of the engine, not of a theme: it must read the same whatever the store's colours are, so it brings its
// own (system fonts, neutral colours, logical properties for the two directions).
const STYLE = `*{box-sizing:border-box}body{margin:0;min-height:100vh;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,"Noto Sans Arabic",Arial,sans-serif;background:#f5f3ef;color:#1b1b1b;line-height:1.7}
main{display:grid;place-items:center;padding:2.5rem 1rem}
.card{inline-size:min(100%,32rem);background:#fff;border:1px solid #e0dbd2;border-radius:14px;padding:2rem 1.5rem;text-align:center;box-shadow:0 6px 24px rgba(0,0,0,.06)}
.mark{display:inline-grid;place-items:center;inline-size:3rem;block-size:3rem;border-radius:50%;background:#fef3c7;color:#92400e;font-size:1.5rem;font-weight:700;margin-block-end:.75rem}
h1{font-size:1.4rem;margin:0 0 .5rem}p{margin:0 0 1.5rem;color:#4b4640}
a.back{display:inline-flex;align-items:center;justify-content:center;min-block-size:44px;padding-inline:1.5rem;border-radius:8px;background:#1f2937;color:#fff;text-decoration:none;font-weight:600}
a.back:focus-visible{outline:3px solid #f59e0b;outline-offset:2px}`;

function pageHtml(language: Language, text: string, bar: string): string {
  const dir = language === 'ar' ? 'rtl' : 'ltr';
  const words = WORDS[language];
  return `<!doctype html><html lang="${language}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(words.heading)}</title><style>${STYLE}</style></head><body data-engine-page="preview_checkout">${bar}<main><div class="card" role="alert"><span class="mark" aria-hidden="true">!</span><h1>${esc(words.heading)}</h1><p>${esc(text)}</p><a class="back" href="/cart">${esc(words.back)}</a></div></main></body></html>`;
}

/** Answers a checkout started from a preview address: 403, no cache, the notice in the page's language (the form's `lang`, else the browser's), under the preview bar like every page of a preview. */
export async function refusePreviewCheckout(request: FastifyRequest, reply: FastifyReply, input: { readonly urls: UrlConfig; readonly messages: MessageCatalog; readonly subdomain: string; readonly previewBar?: PreviewBarFor | undefined }): Promise<FastifyReply> {
  setStorefrontHeaders(reply, input.urls);
  reply.header('cache-control', 'no-store').header('x-robots-tag', 'noindex');
  const language = languageChoice(fieldsOf(request.body).first('lang')) ?? pickLanguage(request.headers['accept-language']);
  const text = messageFor(input.messages, 'forbidden', PREVIEW_ONLY, language);
  const wantsJson = (request.headers.accept ?? '').includes('application/json');
  if (wantsJson) return reply.code(403).send({ code: PREVIEW_ONLY, message: text });
  const bar = (await input.previewBar?.({ subdomain: input.subdomain, language })) ?? '';
  return reply.code(403).header('content-type', 'text/html; charset=utf-8').send(pageHtml(language, text, bar));
}
