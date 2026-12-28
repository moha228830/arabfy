// A campaign as a mail (spec 18.15): a plain HTML page and the same words as text. Every word escaped; no pixel, no script.
import type { Language, Version } from './campaign.ts';

export interface ProductCard {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly image: string | undefined;
  readonly price: string;
}

export interface MailContext {
  readonly shopName: string;
  readonly language: Language;
  /** A store path as the full address with the campaign's UTM. */
  link(path: string): string;
  readonly images: ReadonlyMap<string, string>;
  readonly products: ReadonlyMap<string, ProductCard>;
  readonly unsubscribeUrl: string;
}

export interface RenderedMail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value: string): string => value.replaceAll(/[&<>"']/gu, (char) => ESCAPES[char] ?? char);

const FOOTER = {
  ar: { why: (shop: string) => `تصلك هذه الرسالة لأنك وافقت على استلام عروض ${shop}.`, leave: 'إلغاء الاشتراك' },
  en: { why: (shop: string) => `You get this because you agreed to receive offers from ${shop}.`, leave: 'Unsubscribe' },
} as const;

export function renderMail(version: Version, ctx: MailContext): RenderedMail {
  const html: string[] = [];
  const text: string[] = [];
  for (const block of version.blocks) {
    if (block.type === 'heading') {
      html.push(`<h2 style="margin:16px 0 8px">${esc(block.text)}</h2>`);
      text.push(block.text);
    } else if (block.type === 'text') {
      html.push(`<p style="margin:0 0 12px;white-space:pre-line">${esc(block.text)}</p>`);
      text.push(block.text);
    } else if (block.type === 'image') {
      const src = ctx.images.get(block.mediaId);
      if (src !== undefined) html.push(`<p><img src="${esc(src)}" alt="${esc(block.alt)}" style="max-width:100%;height:auto"></p>`);
    } else if (block.type === 'button') {
      const url = ctx.link(block.path);
      html.push(`<p style="margin:16px 0"><a href="${esc(url)}" style="display:inline-block;padding:10px 20px;border-radius:6px;background:#1b1b1b;color:#ffffff;text-decoration:none">${esc(block.label)}</a></p>`);
      text.push(`${block.label}: ${url}`);
    } else {
      for (const product of block.productIds.flatMap((pid) => ctx.products.get(pid) ?? [])) {
        const url = ctx.link(product.path);
        const picture = product.image === undefined ? '' : `<img src="${esc(product.image)}" alt="" width="160" style="max-width:160px;height:auto"><br>`;
        html.push(`<p style="margin:0 0 12px"><a href="${esc(url)}">${picture}${esc(product.title)}</a><br>${esc(product.price)}</p>`);
        text.push(`${product.title} ${product.price}: ${url}`);
      }
    }
  }
  const footer = FOOTER[ctx.language];
  const dir = ctx.language === 'ar' ? 'rtl' : 'ltr';
  const page = `<!doctype html><html lang="${ctx.language}" dir="${dir}"><body style="margin:0;font-family:Tahoma,Arial,sans-serif;color:#1b1b1b"><div style="max-width:560px;margin:0 auto;padding:16px"><p style="color:#5c5650">${esc(ctx.shopName)}</p>${html.join('')}<hr><p style="font-size:12px;color:#5c5650">${esc(footer.why(ctx.shopName))} <a href="${esc(ctx.unsubscribeUrl)}">${footer.leave}</a></p></div></body></html>`;
  text.push(`${footer.why(ctx.shopName)} ${footer.leave}: ${ctx.unsubscribeUrl}`);
  return { subject: version.subject, html: page, text: text.join('\n\n') };
}
