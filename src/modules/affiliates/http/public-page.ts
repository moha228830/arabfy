// The affiliate's own page (spec 18.14), on the checkout host: opened by its long secret link, no sign-in. Counts,
// orders by number and date and money, and nothing about any shopper.
import type { FastifyPluginAsync } from 'fastify';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { formatMoney, money } from '../../../kernel/money/money.ts';
import type { AffiliateService, PublicStatement } from '../application/service.ts';

const WORDS = {
  ar: { title: 'عمولتك', clicks: 'الزيارات من رابطك', pending: 'معلّقة', payable: 'مستحقة الدفع', paid: 'مدفوعة', order: 'الطلب', date: 'التاريخ', amount: 'قيمة الطلب', commission: 'العمولة', status: 'الحالة', none: 'لا طلبات بعد', missing: 'هذا الرابط لم يعد يعمل', states: { pending: 'معلّقة', payable: 'مستحقة', paid: 'مدفوعة', none: 'بلا عمولة', reversal: 'تُخصم' } },
  en: { title: 'Your commission', clicks: 'Visits from your link', pending: 'Pending', payable: 'Payable', paid: 'Paid', order: 'Order', date: 'Date', amount: 'Order amount', commission: 'Commission', status: 'Status', none: 'No orders yet', missing: 'This link no longer works', states: { pending: 'Pending', payable: 'Payable', paid: 'Paid', none: 'No commission', reversal: 'To be deducted' } },
} as const;

type Language = keyof typeof WORDS;

const esc = (text: string): string => text.replaceAll(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`);

function shell(language: Language, title: string, body: string): string {
  return `<!doctype html>
<html lang="${language}" dir="${language === 'ar' ? 'rtl' : 'ltr'}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><link rel="stylesheet" href="/checkout.css"></head>
<body><main>${body}</main></body>
</html>`;
}

function page(language: Language, s: PublicStatement): string {
  const w = WORDS[language];
  const show = (minor: string): string => {
    if (!isCurrencyCode(s.currency)) return esc(minor);
    const value = BigInt(minor);
    const text = formatMoney(money(value < 0n ? -value : value, s.currency));
    return esc(`${value < 0n ? '-' : ''}${text} ${s.currency}`);
  };
  const totals = `<table class="totals"><tr><td>${w.pending}</td><td>${show(s.pendingMinor)}</td></tr><tr><td>${w.payable}</td><td>${show(s.payableMinor)}</td></tr><tr><td>${w.paid}</td><td>${show(s.paidMinor)}</td></tr></table>`;
  const rows = s.orders.map((o) => `<tr><td>#${o.number}</td><td>${o.date.toISOString().slice(0, 10)}</td><td>${show(o.amountMinor)}</td><td>${show(o.commissionMinor)}</td><td>${w.states[o.status]}</td></tr>`);
  const list = rows.length === 0 ? `<p class="muted">${w.none}</p>` : `<table><thead><tr><th>${w.order}</th><th>${w.date}</th><th>${w.amount}</th><th>${w.commission}</th><th>${w.status}</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
  return shell(language, `${w.title} - ${s.storeName}`, `<h1>${w.title} - ${esc(s.storeName)}</h1><p>${esc(s.name)}</p><section class="card"><p>${w.clicks}: ${s.clicks}</p>${totals}</section><section class="card">${list}</section>`);
}

export function affiliatePageRoutes(deps: { readonly affiliates: Pick<AffiliateService, 'publicStatement'>; readonly host: RegExp }): FastifyPluginAsync {
  return async (app) => {
    app.get<{ Params: { token: string }; Querystring: { lang?: string } }>('/partner/:token', { constraints: { host: deps.host } }, async (request, reply) => {
      const asked = request.query.lang ?? request.headers['accept-language'] ?? 'ar';
      const language: Language = asked.startsWith('en') ? 'en' : 'ar';
      reply
        .header('content-type', 'text/html; charset=utf-8')
        .header('cache-control', 'no-store')
        .header('referrer-policy', 'no-referrer')
        .header('x-content-type-options', 'nosniff')
        .header('x-robots-tag', 'noindex')
        .header('content-security-policy', "default-src 'none'; style-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
      const statement = await deps.affiliates.publicStatement(request.params.token);
      if (statement === undefined) return reply.code(404).send(shell(language, WORDS[language].missing, `<p>${WORDS[language].missing}</p>`));
      return reply.code(200).send(page(language, statement));
    });
  };
}
