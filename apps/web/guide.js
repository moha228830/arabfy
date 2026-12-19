// The guide page (#253): one document in two languages, shown by `?lang=` first, then the language the product page keeps.
const KEY = 'nobel.uiLanguage';

function chosen() {
  const asked = new URLSearchParams(location.search).get('lang');
  if (asked === 'en' || asked === 'ar') return asked;
  try { return localStorage.getItem(KEY) === 'en' ? 'en' : 'ar'; } catch { return 'ar'; }
}

function show(language) {
  const root = document.documentElement;
  root.lang = language;
  root.dir = language === 'en' ? 'ltr' : 'rtl';
  root.dataset.ui = language;
  document.title = language === 'en' ? 'Guide' : 'الشروحات';
}

show(chosen());
document.addEventListener('DOMContentLoaded', () => {
  document.querySelector('#g-lang')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.ui === 'en' ? 'ar' : 'en';
    try { if (next === 'en') localStorage.setItem(KEY, 'en'); else localStorage.removeItem(KEY); } catch { /* private window */ }
    show(next);
    const url = new URL(location.href);
    url.searchParams.set('lang', next);
    history.replaceState(null, '', url);
  });
});

// Tabs (owner, 2026-12-07): one part of the guide at a time. Without the script every part shows, and print shows them all.
const PARTS = ['start', 'ai', 'templates', 'editor', 'advanced', 'publish', 'balance', 'services'];
const NEXT = { ar: 'التالي', en: 'Next' };
const BACK = { ar: 'السابق', en: 'Back' };

function label(link) { return link.textContent.replace(/^[\d٠-٩]+\.\s*/, ''); }

function select(part, scroll) {
  for (const article of document.querySelectorAll('article[lang]')) {
    const language = article.lang;
    for (const step of article.querySelectorAll('.g-step')) step.classList.toggle('g-on', step.id === `${language}-${part}`);
    for (const link of article.querySelectorAll('.g-toc a')) {
      const on = link.getAttribute('href') === `#${language}-${part}`;
      link.setAttribute('aria-selected', String(on));
      if (on && article.offsetParent !== null) link.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  if (scroll) {
    const nav = [...document.querySelectorAll('.g-toc')].find((n) => n.offsetParent !== null);
    if (nav && scrollY > nav.offsetTop) scrollTo({ top: nav.offsetTop - 60 });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  document.documentElement.classList.add('g-tabs');
  for (const article of document.querySelectorAll('article[lang]')) {
    const language = article.lang;
    const links = [...article.querySelectorAll('.g-toc a')];
    article.querySelector('.g-toc')?.setAttribute('role', 'tablist');
    for (const link of links) {
      link.setAttribute('role', 'tab');
      link.addEventListener('click', (event) => {
        event.preventDefault();
        const part = link.getAttribute('href').slice(language.length + 2);
        history.replaceState(null, '', link.getAttribute('href'));
        select(part, true);
      });
    }
    PARTS.forEach((part, index) => {
      const step = article.querySelector(`#${language}-${part}`);
      if (!step) return;
      const bar = document.createElement('div');
      bar.className = 'g-step-nav';
      for (const [to, words, cls] of [[index - 1, BACK[language], 'g-btn'], [index + 1, NEXT[language], 'g-btn g-primary']]) {
        const link = links[to];
        if (!link) { bar.append(document.createElement('span')); continue; }
        const button = document.createElement('a');
        button.className = cls;
        button.href = link.getAttribute('href');
        button.textContent = `${words}: ${label(link)}`;
        button.addEventListener('click', (event) => { event.preventDefault(); link.click(); });
        bar.append(button);
      }
      step.append(bar);
    });
  }
  document.querySelector('#g-lang')?.addEventListener('click', () => {
    const on = document.querySelector('.g-step.g-on');
    if (on) select(on.id.replace(/^(ar|en)-/, ''), false);
  });
  const asked = location.hash.replace(/^#(ar|en)-/, '');
  select(PARTS.includes(asked) ? asked : PARTS[0], false);
});
