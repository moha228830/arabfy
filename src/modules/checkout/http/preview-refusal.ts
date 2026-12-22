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

function pageHtml(language: Language, text: string): string {
  const dir = language === 'ar' ? 'rtl' : 'ltr';
  const style = 'font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.7;text-align:center';
  return `<!doctype html><html lang="${language}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(text)}</title></head><body style="${style}"><p>${esc(text)}</p><p><a href="/cart">${language === 'ar' ? 'العودة إلى السلة' : 'Back to the cart'}</a></p></body></html>`;
}

/** Answers a checkout started from a preview address: 403, no cache, the notice in the page's language (the form's `lang`, else the browser's). */
export function refusePreviewCheckout(request: FastifyRequest, reply: FastifyReply, urls: UrlConfig, messages: MessageCatalog): FastifyReply {
  setStorefrontHeaders(reply, urls);
  reply.header('cache-control', 'no-store').header('x-robots-tag', 'noindex');
  const language = languageChoice(fieldsOf(request.body).first('lang')) ?? pickLanguage(request.headers['accept-language']);
  const text = messageFor(messages, 'forbidden', PREVIEW_ONLY, language);
  const wantsJson = (request.headers.accept ?? '').includes('application/json');
  if (wantsJson) return reply.code(403).send({ code: PREVIEW_ONLY, message: text });
  return reply.code(403).header('content-type', 'text/html; charset=utf-8').send(pageHtml(language, text));
}
