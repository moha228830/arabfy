// The script a store's page loads when the store enabled a pixel (spec 18.16). It is static: what differs is in the tag's
// data. It builds each provider's official queue, loads the provider's library with `async`, and sends the events of this page.
// With the consent switch on nothing is loaded until the shopper accepts. It never holds up the page.
import { PIXEL_CLAIM_PATH } from '../application/service.ts';

export const PIXEL_SCRIPT = `(function () {
  var tag = document.currentScript;
  if (!tag) return;
  var cfg;
  try { cfg = JSON.parse(tag.getAttribute('data-cfg')); } catch (error) { return; }
  var ids = cfg.i || {};
  var started = false;

  function load(src) {
    var s = document.createElement('script');
    s.async = true;
    s.src = src;
    document.head.appendChild(s);
  }

  function setUp() {
    if (ids.meta) {
      var f = window.fbq;
      if (!f) {
        f = window.fbq = function () { if (f.callMethod) f.callMethod.apply(f, arguments); else f.queue.push(arguments); };
        if (!window._fbq) window._fbq = f;
        f.push = f;
        f.loaded = true;
        f.version = '2.0';
        f.queue = [];
      }
      load('https://connect.facebook.net/en_US/fbevents.js');
      f('init', ids.meta);
      f('track', 'PageView');
    }
    if (ids.tiktok) {
      window.TiktokAnalyticsObject = 'ttq';
      var t = window.ttq = window.ttq || [];
      t.methods = ['page', 'track', 'identify', 'instances', 'debug', 'on', 'off', 'once', 'ready', 'alias', 'group', 'enableCookie', 'disableCookie'];
      t.setAndDefer = function (target, method) { target[method] = function () { target.push([method].concat(Array.prototype.slice.call(arguments, 0))); }; };
      t.methods.forEach(function (m) { t.setAndDefer(t, m); });
      var src = 'https://analytics.tiktok.com/i18n/pixel/events.js';
      t._i = t._i || {};
      t._i[ids.tiktok] = [];
      t._i[ids.tiktok]._u = src;
      t._t = t._t || {};
      t._t[ids.tiktok] = +new Date();
      t._o = t._o || {};
      t._o[ids.tiktok] = {};
      load(src + '?sdkid=' + encodeURIComponent(ids.tiktok) + '&lib=ttq');
      t.page();
    }
    if (ids.snap) {
      var sn = window.snaptr;
      if (!sn) {
        sn = window.snaptr = function () { if (sn.handleRequest) sn.handleRequest.apply(sn, arguments); else sn.queue.push(arguments); };
        sn.queue = [];
      }
      load('https://sc-static.net/scevent.min.js');
      sn('init', ids.snap);
      sn('track', 'PAGE_VIEW');
    }
    if (ids.google) {
      window.dataLayer = window.dataLayer || [];
      window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
      window.gtag('js', new Date());
      window.gtag('config', ids.google);
      load('https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(ids.google));
    }
  }

  var NAMES = {
    view: ['ViewContent', 'ViewContent', 'VIEW_CONTENT', 'view_item'],
    cart: ['AddToCart', 'AddToCart', 'ADD_CART', 'add_to_cart'],
    checkout: ['InitiateCheckout', 'InitiateCheckout', 'START_CHECKOUT', 'begin_checkout'],
    purchase: ['Purchase', 'Purchase', 'PURCHASE', 'purchase']
  };

  function track(kind, data) {
    var names = NAMES[kind];
    var has = typeof data.value === 'number';
    var base = {};
    if (data.id) { base.content_ids = [data.id]; base.content_type = 'product'; }
    if (has) { base.value = data.value; base.currency = data.currency; }
    else if (data.currency) base.currency = data.currency;
    if (ids.meta) window.fbq('track', names[0], base, data.eventId ? { eventID: data.eventId } : undefined);
    if (ids.tiktok) {
      var tt = {};
      if (data.id) { tt.content_id = data.id; tt.content_type = 'product'; }
      if (has) { tt.value = data.value; tt.currency = data.currency; }
      window.ttq.track(names[1], tt, data.eventId ? { event_id: data.eventId } : undefined);
    }
    if (ids.snap) {
      var sp = {};
      if (data.id) sp.item_ids = [data.id];
      if (has) { sp.price = data.value; sp.currency = data.currency; }
      if (data.eventId) { sp.transaction_id = data.eventId; sp.client_dedup_id = data.eventId; }
      window.snaptr('track', names[2], sp);
    }
    if (ids.google) {
      var g = {};
      if (has) { g.value = data.value; g.currency = data.currency; }
      if (data.id) g.items = [{ item_id: data.id }];
      if (data.eventId) g.transaction_id = data.eventId;
      window.gtag('event', names[3], g);
    }
  }

  function added(id) {
    var p = cfg.pr;
    track('cart', p ? { id: p.id, value: p.value, currency: p.currency } : { id: id });
  }

  function watchCart() {
    // A plain form post: fired when nothing on the page stopped it (an AJAX theme stops it and is seen by fetch below).
    window.addEventListener('submit', function (event) {
      var form = event.target;
      if (event.defaultPrevented || !form || !form.getAttribute || (form.getAttribute('action') || '').indexOf('/cart/add') !== 0) return;
      var field = form.querySelector('[name="id"]');
      added(field ? field.value : undefined);
    });
    var send = window.fetch;
    if (!send) return;
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : input && input.url ? input.url : '';
      var call = send.apply(this, arguments);
      if (String((init && init.method) || 'GET').toUpperCase() === 'POST' && url.indexOf('/cart/add') !== -1) {
        var body = init && init.body;
        var id = body && body.get ? body.get('id') : undefined;
        call.then(function (response) { if (response.ok) added(id || undefined); }).catch(function () {});
      }
      return call;
    };
  }

  function claimPurchase() {
    if (!cfg.o) return;
    fetch('${PIXEL_CLAIM_PATH}', { method: 'POST', body: JSON.stringify({ c: cfg.o.claim }), keepalive: true })
      .then(function (response) { return response.status === 200 ? response.json() : null; })
      .then(function (p) { if (p) track('purchase', { eventId: p.eventId, value: p.value, currency: p.currency }); })
      .catch(function () {});
  }

  function start() {
    if (started) return;
    started = true;
    setUp();
    watchCart();
    if (cfg.p === 'product' && cfg.pr) track('view', cfg.pr);
    if (cfg.p === 'checkout' && cfg.co) track('checkout', cfg.co);
    if (cfg.p === 'thanks') claimPurchase();
  }

  // The choice is a cookie of the stores' domain, named for this store, so the checkout host reads what the shop host was told.
  var name = 'arabfy_consent_' + cfg.s;
  function choice() {
    var found = document.cookie.split('; ').filter(function (part) { return part.indexOf(name + '=') === 0; })[0];
    return found ? found.slice(name.length + 1) : '';
  }
  function keep(value) {
    document.cookie = name + '=' + value + '; Path=/; Max-Age=15552000; SameSite=Lax' + (cfg.d ? '; Domain=' + cfg.d : '') + (location.protocol === 'https:' ? '; Secure' : '');
  }

  function banner() {
    var ar = cfg.l === 'ar';
    var page = getComputedStyle(document.body);
    var box = document.createElement('div');
    box.className = 'arabfy-consent';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', ar ? 'ملفات تعريف الارتباط' : 'Cookies');
    box.dir = ar ? 'rtl' : 'ltr';
    var s = box.style;
    s.position = 'fixed';
    s.insetInline = '0';
    s.bottom = '0';
    s.zIndex = '2147483000';
    s.padding = '12px 16px';
    s.display = 'flex';
    s.flexWrap = 'wrap';
    s.gap = '12px';
    s.alignItems = 'center';
    s.justifyContent = 'center';
    s.fontFamily = page.fontFamily;
    s.background = page.backgroundColor === 'rgba(0, 0, 0, 0)' ? '#fff' : page.backgroundColor;
    s.color = page.color;
    s.borderTop = '1px solid ' + page.color;
    var text = document.createElement('span');
    text.textContent = ar ? 'نستخدم ملفات تعريف الارتباط لقياس إعلاناتنا.' : 'We use cookies to measure our ads.';
    box.appendChild(text);
    function button(label, value) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      var bs = b.style;
      bs.font = 'inherit';
      bs.cursor = 'pointer';
      bs.padding = '8px 18px';
      bs.minHeight = '44px';
      bs.borderRadius = '6px';
      bs.border = '1px solid ' + page.color;
      bs.background = value === 'yes' ? page.color : 'transparent';
      bs.color = value === 'yes' ? s.background : page.color;
      b.addEventListener('click', function () {
        keep(value);
        box.remove();
        if (value === 'yes') start();
      });
      box.appendChild(b);
    }
    button(ar ? 'أوافق' : 'Accept', 'yes');
    button(ar ? 'لا أوافق' : 'Decline', 'no');
    document.body.appendChild(box);
  }

  function begin() {
    if (!cfg.b) return start();
    var chosen = choice();
    if (chosen === 'yes') return start();
    // A frame is never seen: it waits for the choice the store's own pages ask for.
    if (chosen !== 'no' && !cfg.f) banner();
  }
  begin();
})();
`;
