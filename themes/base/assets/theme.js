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
    const measure = () => doc.body.style.setProperty('--header-h', `${header.offsetHeight}px`);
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
        /* The input says how a quantity moves (a weight in steps of 250, a least, a most); an ordinary product moves by one from 1 to 99. */
        const unit = Number(input.step) > 0 ? Number(input.step) : 1;
        const least = Number(input.min) > 0 ? Number(input.min) : 1;
        const most = Number(input.max) > 0 ? Number(input.max) : 99;
        const next = (Number.parseInt(input.value, 10) || least) + Number(step.getAttribute('data-qty-step')) * unit;
        input.value = String(Math.min(most, Math.max(least, next)));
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
    /* A variant with its own picture brings that picture into view. */
    chips.forEach((chip) => chip.addEventListener('change', () => {
      const wanted = chip.dataset.image ?? '';
      if (wanted === '') return;
      const slide = $$('[data-slide]', product).find((node) => $('img', node)?.getAttribute('src') === wanted);
      slide?.scrollIntoView({ behavior, inline: 'start', block: 'nearest' });
    }));
  });

  /* Add-ons: a group that allows several choices stops offering more once the most is chosen. */
  $$('[data-addon-group]').forEach((group) => {
    const max = Number(group.getAttribute('data-max'));
    const boxes = $$('input[type="checkbox"]', group);
    if (boxes.length === 0 || !(max > 0)) return;
    const sync = () => {
      const full = boxes.filter((box) => box.checked).length >= max;
      boxes.forEach((box) => { box.disabled = full && !box.checked; });
    };
    boxes.forEach((box) => box.addEventListener('change', sync));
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

  /* Scrolling tracks (the product rail, the slider, the single-quote strip): arrows that show only while the track can scroll,
     dots and an optional autoplay for sliders. The track itself scrolls and snaps without any of this. */
  $$('[data-scroller]').forEach((box) => {
    const track = $('[data-track]', box) ?? $('.slider__track', box);
    if (!track) return;
    const nav = $('[data-scroller-nav]', box);
    const prev = $('[data-scroll="-1"]', box);
    const next = $('[data-scroll="1"]', box);
    const dots = $$('[data-dot]', box);
    const rtl = () => getComputedStyle(track).direction === 'rtl';
    const slides = Array.from(track.children);
    const update = () => {
      const room = track.scrollWidth - track.clientWidth;
      const pos = Math.abs(track.scrollLeft);
      if (nav) nav.hidden = room <= 2;
      if (prev) prev.disabled = pos <= 2;
      if (next) next.disabled = pos >= room - 2;
      const origin = track.getBoundingClientRect().left;
      let at = 0;
      let best = Infinity;
      slides.forEach((slide, index) => {
        const gap = Math.abs(slide.getBoundingClientRect().left - origin);
        if (gap < best) { best = gap; at = index; }
      });
      dots.forEach((dot, index) => {
        dot.classList.toggle('is-active', index === at);
        if (index === at) dot.setAttribute('aria-current', 'true');
        else dot.removeAttribute('aria-current');
      });
    };
    const go = (direction) => {
      const sign = rtl() ? -1 : 1;
      const room = track.scrollWidth - track.clientWidth;
      const pos = Math.abs(track.scrollLeft);
      if (direction > 0 && pos >= room - 2 && box.hasAttribute('data-autoplay')) track.scrollTo({ left: 0, behavior });
      else track.scrollBy({ left: direction * sign * track.clientWidth * 0.9, behavior });
    };
    prev?.addEventListener('click', () => go(-1));
    next?.addEventListener('click', () => go(1));
    dots.forEach((dot, index) => dot.addEventListener('click', () => {
      const slide = slides[index];
      if (slide) track.scrollTo({ left: track.scrollLeft + slide.getBoundingClientRect().left - track.getBoundingClientRect().left, behavior });
    }));
    track.addEventListener('scroll', update, { passive: true });
    /* A resize makes the browser re-snap a right-to-left track to another slide: put it back on the one that was showing. */
    let showing = 0;
    track.addEventListener('scroll', () => { showing = Math.max(0, slides.findIndex((slide) => Math.abs(slide.getBoundingClientRect().left - track.getBoundingClientRect().left) < 2)); }, { passive: true });
    window.addEventListener('resize', () => {
      if (dots.length > 0) track.scrollLeft = (rtl() ? -1 : 1) * showing * track.clientWidth;
      update();
    });
    if ('ResizeObserver' in window) new ResizeObserver(update).observe(track);
    if (dots.length > 0) $('[data-dots]', box)?.removeAttribute('hidden');
    update();
    const seconds = Number(box.getAttribute('data-autoplay')) || 0;
    if (seconds > 0 && !calm && slides.length > 1) {
      let paused = false;
      ['pointerenter', 'focusin', 'touchstart'].forEach((name) => box.addEventListener(name, () => { paused = true; }, { passive: true }));
      ['pointerleave', 'focusout'].forEach((name) => box.addEventListener(name, () => { paused = false; }));
      window.setInterval(() => { if (!paused && !doc.hidden) go(1); }, seconds * 1000);
    }
  });

  /* Quick add on a product with variants: the plus opens a small chooser inside the card, with the first available choice picked. */
  doc.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const opener = target?.closest('[data-choose-open]');
    const closer = target?.closest('[data-choose-close]');
    const card = target?.closest('.card');
    $$('.card [data-choose]:not([hidden])').forEach((panel) => {
      if (panel.closest('.card') !== card) closeChooser(panel);
    });
    if (opener && card) {
      event.preventDefault();
      const panel = $('[data-choose]', card);
      if (!panel) return;
      if (panel.hidden) {
        panel.hidden = false;
        opener.setAttribute('aria-expanded', 'true');
        ($('input:checked', panel) ?? $('input:not(:disabled)', panel))?.focus();
      } else closeChooser(panel);
    } else if (closer && card) {
      const panel = $('[data-choose]', card);
      if (panel) closeChooser(panel);
    }
  });
  const closeChooser = (panel) => {
    panel.hidden = true;
    const opener = $('[data-choose-open]', panel.closest('.card') ?? doc);
    opener?.setAttribute('aria-expanded', 'false');
    if (opener && panel.contains(doc.activeElement)) opener.focus();
  };
  doc.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const open = $$('.card [data-choose]:not([hidden])');
    open.forEach(closeChooser);
  });

  doc.addEventListener('submit', (event) => {
    const panel = event.target instanceof HTMLFormElement ? $('[data-choose]', event.target) : null;
    if (panel) window.setTimeout(() => closeChooser(panel), 0);
  });

  /* Featured product: the chosen chip sets the price shown. */
  $$('[data-vp]').forEach((box) => {
    const now = $('[data-vp-now]', box);
    $$('[data-variants] input[type="radio"]', box).forEach((chip) => chip.addEventListener('change', () => {
      if (now && chip.dataset.price) now.textContent = chip.dataset.price;
    }));
  });

  /* Lookbook: on a touch screen the first tap on a dot opens its card, the second goes to the product. */
  $$('[data-spot]').forEach((spot) => spot.addEventListener('click', (event) => {
    if (spot.classList.contains('is-open') || !window.matchMedia('(hover: none)').matches) return;
    event.preventDefault();
    $$('[data-spot].is-open').forEach((other) => other.classList.remove('is-open'));
    spot.classList.add('is-open');
  }));
  doc.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || event.target.closest('[data-spot]')) return;
    $$('[data-spot].is-open').forEach((spot) => spot.classList.remove('is-open'));
  });

  /* Countdown: counts to the end time (UTC seconds in the attribute) and hides the banner when it is over. */
  $$('[data-countdown]').forEach((box) => {
    const end = Number(box.getAttribute('data-countdown')) * 1000;
    const cells = { d: $('[data-cd="d"] bdi', box), h: $('[data-cd="h"] bdi', box), m: $('[data-cd="m"] bdi', box), s: $('[data-cd="s"] bdi', box) };
    const tick = () => {
      const left = Math.max(0, Math.floor((end - Date.now()) / 1000));
      if (left === 0) { box.hidden = true; return false; }
      const parts = { d: Math.floor(left / 86400), h: Math.floor((left % 86400) / 3600), m: Math.floor((left % 3600) / 60), s: left % 60 };
      Object.entries(cells).forEach(([key, node]) => { if (node) node.textContent = String(parts[key]); });
      return true;
    };
    if (!tick()) return;
    const timer = window.setInterval(() => { if (!tick()) window.clearInterval(timer); }, 1000);
  });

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
