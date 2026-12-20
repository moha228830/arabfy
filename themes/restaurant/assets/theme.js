/* Progressive enhancement only: the theme works without this file. */
(() => {
  'use strict';

  const select = document.querySelector('[data-variant-select]');
  const now = document.querySelector('[data-price-now]');
  const compare = document.querySelector('[data-price-compare]');
  if (!(select instanceof HTMLSelectElement) || !now || !compare) return;

  /* Show the chosen variant's price (the server rendered the first one). */
  select.addEventListener('change', () => {
    const option = select.selectedOptions[0];
    if (!option) return;
    now.textContent = option.dataset.price ?? '';
    const was = option.dataset.compare ?? '';
    compare.textContent = was;
    compare.hidden = was === '';
  });
})();
