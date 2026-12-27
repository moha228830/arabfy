// What the two sweeps look for, measured in the real page (spec 13.6: what is seen is checked in a real browser).
//   pieces()    every string a person is shown or told: visible text, placeholders, labels, titles, alt text, the title bar
//   foreign()   the pieces that are in the other language than the page's, once what a person typed is taken out
//   layout()    horizontal overflow, interactive elements that leave the screen sideways, and ones that lie over each other
// The two functions below run inside the page (`page.evaluate` serialises them), so what they use is declared inside them.
// oxlint-disable unicorn/consistent-function-scoping
import type { Page } from 'playwright';
import type { Lang } from './world.ts';

export interface Piece {
  readonly text: string;
  readonly where: string;
}

/** Every shown string, with a short path to the element that carries it. Runs inside the page. */
export async function pieces(page: Page, lang: Lang): Promise<Piece[]> {
  return page.evaluate((pageLanguage) => {
    const out: { text: string; where: string }[] = [];
    const other = pageLanguage === 'ar' ? 'en' : 'ar';
    const describe = (el: Element): string => {
      const parts: string[] = [];
      for (let node: Element | null = el; node !== null && parts.length < 4; node = node.parentElement) {
        const id = node.id === '' ? '' : `#${node.id}`;
        const cls = typeof node.className === 'string' && node.className.trim() !== '' ? `.${node.className.trim().split(/\s+/u)[0] ?? ''}` : '';
        parts.unshift(`${node.tagName.toLowerCase()}${id}${cls}`);
      }
      return parts.join(' > ');
    };
    // The brand mark is a letter drawn as a picture; a language switch names its target in that language's own letters.
    // A sample of a typeface is set in the typeface's own script, and is a picture of the font.
    // A code sample is a program, written in the program's own words, whatever the screen's language.
    const decorative = (el: Element): boolean => el.closest('.brand-mark, [data-logo], .sanono-font-sample, pre.code-sample') !== null;
    const foreignName = (el: Element): boolean => {
      const holder = el.closest(`[lang="${other}"]`);
      return holder !== null && (holder.textContent ?? '').trim().length <= 24;
    };
    const visible = (el: Element): boolean => el instanceof HTMLElement && el.checkVisibility({ checkVisibilityCSS: true });
    const add = (text: string | null | undefined, el: Element): void => {
      const clean = (text ?? '').replace(/\s+/gu, ' ').trim();
      if (clean !== '' && !decorative(el) && !foreignName(el)) out.push({ text: clean, where: describe(el) });
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const parent = node.parentElement;
      // A text area's content is what a person typed (the policies' defaults are text to edit, in both languages).
      if (parent === null || parent.closest('script, style, noscript, template, [hidden], svg, textarea') !== null) continue;
      if (parent.tagName === 'OPTION' || parent.tagName === 'OPTGROUP') {
        add(node.textContent, parent);
        continue;
      }
      if (visible(parent)) add(node.textContent, parent);
    }
    for (const el of document.querySelectorAll('[placeholder], [aria-label], [title], img[alt], input[type="submit"], input[type="button"]')) {
      if (el.closest('script, style, template, [hidden]') !== null || !visible(el)) continue;
      for (const name of ['placeholder', 'aria-label', 'title', 'alt']) add(el.getAttribute(name), el);
      if (el instanceof HTMLInputElement && (el.type === 'submit' || el.type === 'button')) add(el.value, el);
    }
    add(document.title, document.documentElement);
    return out;
  }, lang);
}

/** What a language switch calls the language it switches to: written in that language, by design. */
const LANGUAGE_NAMES: ReadonlySet<string> = new Set(['English', 'EN', 'العربية', 'العربيّة', 'AR', 'ع']);
const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/u;
const LATIN_WORD = /[A-Za-z]{2,}/u;

/**
 * Names that are written the same in both languages: file formats, key names, a unit, the typefaces' own names and the
 * address a page names. Currency codes and ordinary words are NOT here: an Arabic screen holds no `SAR` and no English.
 */
const TECHNICAL = /\b(?:PDF|PNG|JPG|JPEG|WebP|CSV|POS|Cmd\+B|Enter|Almarai|Cairo|El Messiri|IBM Plex Sans Arabic|Inter|Montserrat|Playfair Display|Poppins|Readex Pro|Tajawal|Estedad)\b|(?<=\d)px\b|\/\?__\w+=\w+/gu;

/** What is not a word of either language: addresses, mail, tokens, codes and the numbers of an order. */
function mask(text: string, typed: readonly string[]): string {
  let out = text;
  for (const word of [...typed].toSorted((a, b) => b.length - a.length)) if (word !== '') out = out.split(word).join(' ');
  return out
    .replaceAll(/(?:https?|otpauth):\/\/\S+/gu, ' ')
    .replaceAll(/\bArabfy\b/gu, ' ')
    .replaceAll(TECHNICAL, ' ')
    .replaceAll(/\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/\S+/gu, ' ')
    .replaceAll(/\b[A-Z0-9]{3,}(?:-[A-Z0-9]{3,})+\b/gu, ' ')
    .replaceAll(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/gu, ' ')
    .replaceAll(/\b[a-z0-9-]+\.(?:localhost|com|net|org)(?::\d+)?(?:\/\S*)?/giu, ' ')
    .replaceAll(/\b[A-Za-z0-9_-]{20,}\b/gu, ' ')
    .replaceAll(/\b[A-Z2-7]{16,}\b/gu, ' ');
}

/** The pieces in the other language. Arabic on an English page is any Arabic letter; English on an Arabic page is any word of two letters. */
export function foreign(found: readonly Piece[], lang: Lang, typed: readonly string[], allowed: readonly RegExp[] = []): string[] {
  const bad = lang === 'ar' ? LATIN_WORD : ARABIC;
  return found.filter((piece) => !LANGUAGE_NAMES.has(piece.text) && !allowed.some((one) => one.test(piece.text)) && bad.test(mask(piece.text, typed))).map((piece) => `${piece.where}: ${piece.text.slice(0, 140)}`);
}


/** Layout at the page's current size. Runs inside the page. */
export async function layout(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const width = document.documentElement.clientWidth;
    const label = (el: Element): string => {
      const id = el.id === '' ? '' : `#${el.id}`;
      const cls = typeof el.className === 'string' && el.className.trim() !== '' ? `.${el.className.trim().split(/\s+/u).slice(0, 2).join('.')}` : '';
      const words = (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 30);
      return `${el.tagName.toLowerCase()}${id}${cls}"${words}"`;
    };
    const box = (el: Element): string => {
      const r = el.getBoundingClientRect();
      return `[${String(Math.round(r.left))}..${String(Math.round(r.right))}]`;
    };

    // A scrolling container (a wide table with its own scroll) keeps what is inside it inside the screen.
    const scrolls = (el: Element): boolean => {
      for (let node = el.parentElement; node !== null && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (/(auto|scroll|hidden|clip)/u.test(style.overflowX) && node.getBoundingClientRect().right <= width + 1 && node.getBoundingClientRect().left >= -1) return true;
      }
      return false;
    };

    if (document.documentElement.scrollWidth > width) {
      const wide: string[] = [];
      for (const el of document.body.querySelectorAll('*')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || (r.right <= width + 0.5 && r.left >= -0.5)) continue;
        const style = getComputedStyle(el);
        if (style.position === 'fixed' || !(el instanceof HTMLElement && el.checkVisibility()) || scrolls(el)) continue;
        wide.push(`${label(el)} ${box(el)}`);
        if (wide.length >= 4) break;
      }
      found.push(`scroll: the page is ${String(document.documentElement.scrollWidth)} wide in ${String(width)}; ${wide.join('; ')}`);
    }

    const SELECTOR = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"]';
    const things: Element[] = [];
    for (const el of document.querySelectorAll(SELECTOR)) {
      if (el.closest('[inert], [hidden]') !== null || !(el instanceof HTMLElement && el.checkVisibility({ checkVisibilityCSS: true }))) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;
      // A skip link, or a drawer, parked wholly off the screen is not on it.
      const style = getComputedStyle(el);
      const parked = (style.position === 'absolute' || style.position === 'fixed') && (r.right <= 0 || r.left >= width);
      if (parked) continue;
      things.push(el);
      if ((r.left < -1 || r.right > width + 1) && !scrolls(el)) found.push(`outside: ${label(el)} ${box(el)} in ${String(width)}`);
    }

    // A link that wraps onto two lines is two boxes, not the one box around both: the lines are what can lie over something.
    // Only the part of a line that is drawn counts: a name cut to two lines still has the boxes of its hidden lines, under
    // the cut, and they lie over nothing a visitor can see or press.
    const clipOf = (el: Element): DOMRect | undefined => {
      for (let node = el.parentElement; node !== null && node !== document.documentElement; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.overflowX !== 'visible' || style.overflowY !== 'visible') return node.getBoundingClientRect();
      }
      return undefined;
    };
    const linesOf = (el: Element): DOMRect[] => {
      const clip = clipOf(el);
      return [...el.getClientRects()]
        .map((r) => {
          if (clip === undefined) return r;
          const left = Math.max(r.left, clip.left);
          const top = Math.max(r.top, clip.top);
          return new DOMRect(left, top, Math.min(r.right, clip.right) - left, Math.min(r.bottom, clip.bottom) - top);
        })
        .filter((r) => r.width > 1 && r.height > 1);
    };
    // A small button laid on a picture's corner on purpose (quick add on a product card): it sits whole inside the link,
    // it is what a press there reaches, and the link keeps the rest of its picture.
    const laidOn = (under: Element, over: Element): boolean => {
      if (getComputedStyle(over).position !== 'absolute') return false;
      const u = under.getBoundingClientRect();
      const o = over.getBoundingClientRect();
      if (o.left < u.left - 1 || o.right > u.right + 1 || o.top < u.top - 1 || o.bottom > u.bottom + 1 || o.width * o.height > (u.width * u.height) / 4) return false;
      const hit = document.elementFromPoint(o.left + o.width / 2, o.top + o.height / 2);
      // Off the screen there is nothing to hit: the same card is judged where it is drawn.
      return hit === null || over.contains(hit);
    };
    // What floats over the page on purpose (a fixed button or bar) is not laid out with it.
    const fixedRoot = (el: Element): Element | null => {
      for (let node: Element | null = el; node !== null && node !== document.documentElement; node = node.parentElement) if (getComputedStyle(node).position === 'fixed' || getComputedStyle(node).position === 'sticky') return node;
      return null;
    };
    const isField = (el: Element): boolean => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
    // A button set inside a field's own box (a microphone in a text area) is part of the field.
    const insideField = (field: Element, inner: Element): boolean => {
      if (!isField(field) || getComputedStyle(inner).position !== 'absolute') return false;
      const f = field.getBoundingClientRect();
      const r = inner.getBoundingClientRect();
      return r.left >= f.left - 1 && r.right <= f.right + 1 && r.top >= f.top - 1 && r.bottom <= f.bottom + 1;
    };
    for (let i = 0; i < things.length; i += 1) {
      const a = things[i];
      if (a === undefined) continue;
      const fa = fixedRoot(a);
      for (let j = i + 1; j < things.length; j += 1) {
        const b = things[j];
        if (b === undefined || a.contains(b) || b.contains(a)) continue;
        // A radio or a box and its own label's text are one control.
        if (a.closest('label') !== null && a.closest('label') === b.closest('label')) continue;
        const fb = fixedRoot(b);
        // Two things in different floating layers (a sheet, and a bar that stays at the sheet's foot) are not laid out together.
        if (fa !== fb || insideField(a, b) || insideField(b, a) || laidOn(a, b) || laidOn(b, a)) continue;
        for (const ra of linesOf(a)) {
          let reported = false;
          for (const rb of linesOf(b)) {
            const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
            const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
            if (w > 2 && h > 2) {
              found.push(`overlap: ${label(a)} ${box(a)} and ${label(b)} ${box(b)} by ${String(Math.round(w))}x${String(Math.round(h))}`);
              reported = true;
              break;
            }
          }
          if (reported) break;
        }
        if (found.length > 30) return found;
      }
    }
    return found;
  });
}

/** Arabic letters join only when nothing spreads them: any Arabic text drawn with letter-spacing is a finding. Runs inside the page. */
export async function spacedArabic(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent === null || !/[؀-ۿ]/u.test(node.textContent ?? '') || parent.closest('script, style, template, [hidden], svg') !== null) continue;
      if (!parent.checkVisibility()) continue;
      const style = getComputedStyle(parent);
      if (style.letterSpacing !== 'normal' && style.letterSpacing !== '0px') out.push(`${parent.tagName.toLowerCase()}.${typeof parent.className === 'string' ? parent.className : ''} letter-spacing ${style.letterSpacing}: ${(node.textContent ?? '').trim().slice(0, 40)}`);
    }
    return out;
  });
}
