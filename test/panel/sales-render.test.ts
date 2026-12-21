// The sales screens' parts, drawn to markup (so no browser): the list shows the three statuses and the late mark,
// the detail offers only what the server allows with the inputs each move needs, the sheet says it is not an
// invoice, and a store with no active zone is told it cannot take orders. The browser test drives the same screens.
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createApi } from '../../apps/panel/src/api/api.ts';
import { createHttp } from '../../apps/panel/src/api/http.ts';
import { OrderDetail, OrderPage, OrderSheet, WhatsappLink } from '../../apps/panel/src/api/sales-schemas.ts';
import type { StoreSummary } from '../../apps/panel/src/api/schemas.ts';
import { t, type Lang } from '../../apps/panel/src/lib/i18n.ts';
import { OrderActions } from '../../apps/panel/src/screens/order-actions.tsx';
import { OrderFacts, OrderTools, WhatsappButton } from '../../apps/panel/src/screens/order.tsx';
import { SheetView } from '../../apps/panel/src/screens/order-sheet.tsx';
import { OrdersTable } from '../../apps/panel/src/screens/orders.tsx';
import { ZonesNotice } from '../../apps/panel/src/screens/zones.tsx';
import { PanelContext, StoreContext } from '../../apps/panel/src/ui/context.tsx';
import { fetchDouble } from './fetch-double.ts';
import { detail, sheetOf, summary } from './sales-fixtures.ts';

const STORE: StoreSummary = { id: 's1', name: 'متجر', subdomain: 'shop', status: 'active', starred: false, currency: 'SAR', locale: 'ar', role: 'owner', scopes: [], createdAt: '2030-01-01T00:00:00.000Z' };
const api = createApi(createHttp({ fetch: fetchDouble().fetch, token: () => 'tok', language: () => 'ar' }));

function draw(node: ReactElement, lang: Lang = 'ar'): string {
  return renderToStaticMarkup(createElement(PanelContext.Provider, { value: { api, lang, setLang: () => undefined, notify: () => undefined } }, createElement(StoreContext.Provider, { value: STORE }, node)));
}
const order = (over: Record<string, unknown> = {}) => OrderDetail.parse(detail(over));
const buttons = (html: string): string[] => [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/gu)].map((m) => (m[1] ?? '').replaceAll(/<[^>]*>/gu, ''));

describe('the list of orders', () => {
  const page = OrderPage.parse({
    items: [
      summary(),
      summary({ id: 'o2', number: 1002, status: 'confirmed', fulfilmentStatus: 'delivery_failed', paymentStatus: 'collected', paymentMethod: 'manual', overdue: true, customerName: 'Omar' }),
    ],
    total: 2,
    limit: 50,
    offset: 0,
  });

  it('shows each order with the three machines, its server total and a link to it', () => {
    const html = draw(createElement(OrdersTable, { storeId: 's1', orders: page.items }), 'en');
    expect(html).toContain('#1001');
    expect(html).toContain('href="#/stores/s1/orders/o1"');
    expect(html).toContain(t('en', 'ostatus.pending_confirmation'));
    expect(html).toContain(t('en', 'fstatus.delivery_failed'));
    expect(html).toContain(t('en', 'pstatus.collected'));
    expect(html).toContain('SAR 150.00');
  });

  it('marks only the late order', () => {
    const html = draw(createElement(OrdersTable, { storeId: 's1', orders: page.items }), 'en');
    expect(html.split(t('en', 'orders.overdue')).length - 1).toBe(1);
    expect(html.indexOf(t('en', 'orders.overdue'))).toBeGreaterThan(html.indexOf('#1002'));
  });
});

describe('the actions of an order', () => {
  it('offers exactly what the server allows', () => {
    const html = draw(createElement(OrderActions, { order: order({ allowedActions: ['prepare', 'ship', 'cancel'] }), role: 'owner', onChanged: () => undefined }), 'en');
    expect(buttons(html)).toEqual([t('en', 'oaction.prepare'), t('en', 'oaction.ship'), t('en', 'oaction.cancel')]);
  });

  it('offers nothing, and says so, for an order that has ended', () => {
    const html = draw(createElement(OrderActions, { order: order({ status: 'cancelled', allowedActions: [] }), role: 'owner', onChanged: () => undefined }), 'en');
    expect(buttons(html)).toEqual([]);
    expect(html).toContain(t('en', 'order.noActions'));
  });

  it('asks for the refund tick, with the server’s total, to cancel a manually paid order', () => {
    const html = draw(createElement(OrderActions, { order: order({ allowedActions: ['cancel'] }), role: 'owner', onChanged: () => undefined, initialOpen: 'cancel' }), 'en');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain(t('en', 'order.refund.tick'));
    expect(html).toContain('SAR 145.00');
    expect(buttons(html)).toContain(t('en', 'order.act.confirm.cancel'));
  });

  it('asks for no tick to cancel an order nobody paid', () => {
    const html = draw(createElement(OrderActions, { order: order({ paymentStatus: 'pending', allowedActions: ['cancel'] }), role: 'owner', onChanged: () => undefined, initialOpen: 'cancel' }), 'en');
    expect(html).not.toContain('type="checkbox"');
  });

  it('asks for the courier on a shipment, the stock choice on a return and a reason on a correction', () => {
    const ship = draw(createElement(OrderActions, { order: order({ allowedActions: ['ship'] }), role: 'owner', onChanged: () => undefined, initialOpen: 'ship' }), 'en');
    expect(ship).toContain(t('en', 'order.courier.name'));
    expect(ship).toContain(t('en', 'order.courier.tracking'));
    const back = draw(createElement(OrderActions, { order: order({ status: 'completed', fulfilmentStatus: 'delivered', allowedActions: ['return_after'] }), role: 'owner', onChanged: () => undefined, initialOpen: 'return_after' }), 'en');
    expect(back).toContain(t('en', 'order.restock'));
    expect(back).toContain(t('en', 'order.refund.tick'));
    const fix = draw(createElement(OrderActions, { order: order({ allowedActions: ['fix_uncollect'] }), role: 'owner', onChanged: () => undefined, initialOpen: 'fix_uncollect' }), 'en');
    expect(fix).toContain(t('en', 'order.reason.required'));
  });

  it('keeps the owner’s corrections from staff', () => {
    const html = draw(createElement(OrderActions, { order: order({ allowedActions: ['prepare', 'fix_uncollect'] }), role: 'staff', onChanged: () => undefined }), 'en');
    expect(buttons(html)).toEqual([t('en', 'oaction.prepare')]);
  });
});

describe('the order itself', () => {
  it('shows the lines, the server’s totals, the customer and the address, and warns of returns', () => {
    const html = draw(createElement(OrderFacts, { order: order({ phoneReturns: 3 }) }), 'en');
    for (const text of ['Cotton shirt', 'Blue / M', 'SAR 140.00', 'SAR 10.00', 'SAR 15.00', 'SAR 145.00', 'sara@example.com', '+966500000001']) expect(html, text).toContain(text);
    expect(html).toContain('جدة');
    expect(html).toContain(t('en', 'order.returns.warn', { count: 3 }));
  });

  it('draws no returns warning for a number with none', () => {
    expect(draw(createElement(OrderFacts, { order: order() }), 'en')).not.toContain(t('en', 'order.returns.warn', { count: 0 }));
  });

  it('opens the WhatsApp link the server made in a new tab, without handing over the page', () => {
    const link = WhatsappLink.parse({ url: 'https://wa.me/966500000001?text=hi', message: 'hi' });
    const html = draw(createElement(WhatsappButton, { link }), 'en');
    expect(html).toContain('href="https://wa.me/966500000001?text=hi"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('opens the print sheet in a new tab too', () => {
    const html = draw(createElement(OrderTools, { order: order() }), 'en');
    expect(html).toContain('href="#/stores/s1/orders/o1/sheet"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });
});

describe('the print sheet', () => {
  const sheet = OrderSheet.parse(sheetOf());

  it('says in Arabic that it is not a tax invoice', () => {
    expect(draw(createElement(SheetView, { sheet }), 'ar')).toContain('ليست فاتورة ضريبية');
  });

  it('says it in English when the panel is in English', () => {
    expect(draw(createElement(SheetView, { sheet }), 'en')).toContain('Not a tax invoice');
  });

  it('carries the number, the customer, the address, the lines and the total', () => {
    const html = draw(createElement(SheetView, { sheet }), 'en');
    for (const text of ['1001', 'سارة العلي', 'شارع الأمير سلطان', 'Cotton shirt', 'SAR 145.00']) expect(html, text).toContain(text);
  });
});

describe('the delivery zones notice', () => {
  it('warns that a store with no active zone cannot take orders', () => {
    const html = draw(createElement(ZonesNotice, { activeZones: 0 }), 'en');
    expect(html).toContain('role="alert"');
    expect(html).toContain(t('en', 'zones.none'));
  });

  it('is silent when there is a zone', () => {
    expect(draw(createElement(ZonesNotice, { activeZones: 2 }), 'en')).toBe('');
  });
});
