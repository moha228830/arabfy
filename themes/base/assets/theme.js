/* Progressive enhancement only: every page works as plain HTML without this file.
   Sticky header, menu and cart drawers, product gallery and variants, quantity stepper,
   mobile add bar, reveal-on-scroll and button micro-interactions. No library. */
(() => {
  'use strict';
  const doc = document;
  const root = doc.documentElement;
  root.classList.add('js');
  const $ = (selector, scope = doc) => scope.querySelector(selector);
  const $$ = (selector, scope = doc) => Array.from(scope.querySelectorAll(selector));
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const behavior = calm ? 'auto' : 'smooth';

  /* Header: solid once scrolled; its height is published for the hero and the sticky columns. */
  const header = $('[data-header]');
  if (header) {
    const measure = () => root.style.setProperty('--header-h', `${header.offsetHeight}px`);
    const onScroll = () => header.classList.toggle('is-scrolled', window.scrollY > 24);
    measure();
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', measure);
  }

  /* Search: on a phone the icon opens the search field under the header. */
  const searchToggle = $('[data-search-toggle]');
  const searchPanel = $('[data-search-panel]');
  const setSearch = (open) => {
    if (!searchToggle || !searchPanel) return;
    searchPanel.classList.toggle('is-open', open);
    searchToggle.setAttribute('aria-expanded', String(open));
  };
  if (searchToggle && searchPanel) {
    searchToggle.addEventListener('click', (event) => {
      if (window.matchMedia('(min-width: 68.75rem)').matches) return;
      event.preventDefault();
      const open = !searchPanel.classList.contains('is-open');
      setSearch(open);
      if (open) $('input', searchPanel)?.focus();
    });
  }

  /* Drawers: the menu and the cart. One open at a time, focus kept inside, Escape closes. */
  let active = null;
  let opener = null;
  const focusable = (scope) => $$('a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])', scope).filter((node) => node.getClientRects().length > 0);
  const closeDrawer = (restore = true) => {
    if (!active) return;
    active.classList.remove('is-open');
    doc.body.classList.remove('has-drawer');
    $$('[data-drawer-open]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
    const back = opener;
    active = null;
    opener = null;
    if (restore && back && back.isConnected) back.focus();
  };
  const openDrawer = (drawer, from) => {
    if (!drawer) return;
    closeDrawer(false);
    setSearch(false);
    active = drawer;
    opener = from ?? doc.activeElement;
    drawer.classList.add('is-open');
    doc.body.classList.add('has-drawer');
    $$(`[data-drawer-open="${drawer.id}"]`).forEach((button) => button.setAttribute('aria-expanded', 'true'));
    (focusable(drawer)[0] ?? drawer).focus({ preventScroll: true });
  };
  doc.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const opens = target.closest('[data-drawer-open]');
    if (opens) {
      openDrawer(doc.getElementById(opens.getAttribute('data-drawer-open') ?? ''), opens);
      return;
    }
    if (target.closest('[data-drawer-close]') || target.closest('[data-overlay]')) {
      closeDrawer();
      return;
    }
    const cart = target.closest('[data-cart-toggle]');
    const drawer = $('#cart-drawer');
    if (cart && drawer && window.location.pathname !== '/cart' && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      event.preventDefault();
      openDrawer(drawer, cart);
    }
    const step = target.closest('[data-qty-step]');
    if (step) {
      const input = $('input', step.closest('[data-qty]') ?? doc);
      if (input instanceof HTMLInputElement) {
        const next = (Number.parseInt(input.value, 10) || 1) + Number(step.getAttribute('data-qty-step'));
        input.value = String(Math.min(99, Math.max(1, next)));
      }
    }
  });
  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (active) closeDrawer();
      else if (searchPanel?.classList.contains('is-open')) {
        setSearch(false);
        searchToggle?.focus();
      }
    } else if (event.key === 'Tab' && active) {
      const nodes = focusable(active);
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && doc.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && doc.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) closeDrawer(false);
  });

  /* Add to cart without leaving the page: post the form, read the cart back from the page the server
     redirects to, swap the drawer in, open it. Any surprise falls back to the ordinary form post. */
  doc.addEventListener('submit', async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.getAttribute('action') !== '/cart/add' || event.defaultPrevented) return;
    const drawer = $('#cart-drawer');
    if (!drawer || !window.fetch || !window.DOMParser) return;
    event.preventDefault();
    const submitter = event.submitter instanceof HTMLElement ? event.submitter : $('button[type="submit"]', form);
    submitter?.classList.add('is-busy');
    try {
      const response = await fetch('/cart/add', { method: 'POST', body: new URLSearchParams(new FormData(form)), credentials: 'same-origin', headers: { Accept: 'text/html' } });
      const next = new DOMParser().parseFromString(await response.text(), 'text/html');
      const fresh = $('[data-cart-panel]', next);
      const current = $('[data-cart-panel]');
      if (!response.ok || !fresh || !current) throw new Error('cart');
      current.replaceWith(fresh);
      const count = $('.header__count');
      const nextCount = $('.header__count', next);
      if (count && nextCount) {
        count.textContent = nextCount.textContent;
        count.hidden = nextCount.hidden;
      }
      submitter?.classList.remove('is-busy');
      openDrawer(drawer, submitter);
    } catch {
      form.submit();
    }
  });

  /* Product gallery: thumbnails scroll the track, the track marks the thumbnail. */
  $$('[data-gallery]').forEach((gallery) => {
    const track = $('[data-gallery-track]', gallery);
    const slides = $$('[data-slide]', gallery);
    const thumbs = $$('[data-thumb]', gallery);
    if (!track || thumbs.length < 2) return;
    const mark = (index) => thumbs.forEach((thumb, position) => thumb.classList.toggle('is-active', position === index));
    thumbs.forEach((thumb, index) => thumb.addEventListener('click', (event) => {
      event.preventDefault();
      slides[index]?.scrollIntoView({ behavior, inline: 'start', block: 'nearest' });
      mark(index);
    }));
    if ('IntersectionObserver' in window) {
      const seen = new IntersectionObserver((entries) => entries.forEach((entry) => {
        if (entry.isIntersecting) mark(slides.indexOf(entry.target));
      }), { root: track, threshold: 0.6 });
      slides.forEach((slide) => seen.observe(slide));
    }
  });

  /* Variants: the chosen chip sets the price, the sale mark and the figure in the mobile bar. */
  $$('[data-product]').forEach((product) => {
    const chips = $$('[data-variants] input[type="radio"]', product);
    if (chips.length === 0) return;
    const compare = $('[data-price-compare]', product);
    const badge = $('[data-price-badge]', product);
    const sync = () => {
      const chosen = chips.find((chip) => chip.checked);
      if (!chosen) return;
      $$('[data-price-now]').forEach((node) => { node.textContent = chosen.dataset.price ?? ''; });
      const was = chosen.dataset.compare ?? '';
      if (compare) { compare.textContent = was; compare.hidden = was === ''; }
      if (badge) { badge.textContent = chosen.dataset.percent ?? ''; badge.hidden = was === ''; }
    };
    chips.forEach((chip) => chip.addEventListener('change', sync));
  });

  /* Mobile add bar: shown while the page's own add button is out of sight. */
  const bar = $('[data-sticky-bar]');
  const addButton = $('[data-add-button]');
  if (bar && addButton && 'IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => { if (entry) bar.classList.toggle('is-visible', !entry.isIntersecting); }).observe(addButton);
    $('[data-sticky-add]', bar)?.addEventListener('click', () => {
      if (addButton.form) addButton.form.requestSubmit(addButton);
    });
  }

  /* Reveal on scroll: CSS does it with a scroll timeline where the browser has one; otherwise here. */
  const timeline = window.CSS && CSS.supports && CSS.supports('animation-timeline: view()');
  if (!timeline && 'IntersectionObserver' in window) {
    const reveal = new IntersectionObserver((entries) => entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-in');
        reveal.unobserve(entry.target);
      }
    }), { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    $$('[data-reveal]').forEach((node) => reveal.observe(node));
  }

  /* Buttons that lean toward a fine pointer. */
  if (!calm && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    $$('[data-magnetic]').forEach((button) => {
      button.addEventListener('pointermove', (event) => {
        const box = button.getBoundingClientRect();
        button.style.setProperty('--mx', `${((event.clientX - box.left - box.width / 2) * 0.16).toFixed(1)}px`);
        button.style.setProperty('--my', `${((event.clientY - box.top - box.height / 2) * 0.26).toFixed(1)}px`);
      });
      button.addEventListener('pointerleave', () => {
        button.style.removeProperty('--mx');
        button.style.removeProperty('--my');
      });
    });
  }
})();
