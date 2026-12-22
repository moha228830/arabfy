// The preview bar (spec 11.4.1, EDT-11): «هذه معاينة، والزبائن يرون النسخة المنشورة» with «نشر» and «تجاهل», put
// at the top of every preview page by the ENGINE, so no theme has to draw it and no theme can leave it out.
//
//  * It is a declarative shadow root (`<template shadowrootmode>`), so no theme CSS reaches inside it and it needs
//    no script: the storefront's policy allows none inline, and a file would be one more request before the page is
//    honest. Its host element carries its own layout as `!important` inline style, which beats any stylesheet
//    rule, even an `!important` one, so a theme cannot hide, shrink or move it.
//  * It is `position: sticky` at the top of the body, in the flow: the theme starts below it, nothing is covered,
//    and it stays in view when the page scrolls.
//  * Its buttons are plain links to the platform's panel for this store. The preview host is another site and
//    holds no session of the merchant's, so it must not publish or discard by itself; the panel is where his
//    session and its request checks are, and where the working draft is shown before it is confirmed.
import { platformOrigin, type UrlConfig } from '../../../../kernel/http/urls.ts';
import type { Locale } from '../../domain/contract.ts';

/** The element's name: a custom element name (it has a hyphen), so no theme styles it by accident. */
export const PREVIEW_BAR_TAG = 'arabfy-preview-bar';

/** What the panel's customize screen is asked to confirm (the `confirm` of its address). */
export type BarAction = 'publish' | 'discard';

/** Where a button goes: the panel's customize screen of the store, told which confirmation to open. */
export function barLink(urls: UrlConfig, storeId: string, action: BarAction): string {
  return `${platformOrigin(urls)}/panel/#/stores/${encodeURIComponent(storeId)}/customize?confirm=${action}`;
}

const WORDS = {
  ar: { sentence: 'هذه معاينة، والزبائن يرون النسخة المنشورة', building: 'يُبنى الآن', publish: 'نشر', discard: 'تجاهل', label: 'شريط المعاينة' },
  en: { sentence: 'This is a preview — customers still see the published version', building: 'Building now', publish: 'Publish', discard: 'Discard', label: 'Preview bar' },
} as const satisfies Record<Locale, unknown>;

// Inline on the host and `!important` on each declaration: the one place a theme's own rules cannot win.
const HOST_STYLE = [
  'all:initial',
  // Where it sits and what box it is.
  'display:block', 'position:sticky', 'top:0', 'inset-inline:0', 'z-index:2147483647', 'float:none', 'flex:0 0 auto', 'grid-column:1/-1',
  'width:100%', 'min-width:0', 'max-width:none', 'height:auto', 'min-height:0', 'max-height:none', 'box-sizing:border-box',
  'margin:0', 'padding:0', 'border:0', 'overflow:visible', 'contain:none', 'content-visibility:visible', 'zoom:1',
  // Nothing that can shrink, move, hide, fade or mask it.
  'transform:none', 'translate:none', 'scale:none', 'rotate:none', 'opacity:1', 'visibility:visible', 'clip:auto', 'clip-path:none',
  'filter:none', 'mask:none', 'mix-blend-mode:normal', 'pointer-events:auto', 'font-size:16px', 'line-height:normal',
]
  .map((declaration) => `${declaration}!important`)
  .join(';');

// Everything inside starts from the initial value of every property, so nothing a theme sets on the host (or on
// `*`) is inherited into the bar; each element then says what it is.
const SHADOW_CSS = `
:host { all: initial; display: block; }
.bar, .bar * { all: initial; }
.bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px 16px; box-sizing: border-box; width: 100%; padding: 8px 16px;
  background: #1f2937; color: #fff; font: 600 14px/1.5 system-ui, "Segoe UI", Tahoma, "Noto Sans Arabic", sans-serif; text-align: center; border-bottom: 2px solid #f59e0b; }
.bar .text { display: block; flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; color: inherit; font: inherit; }
.bar .actions { display: flex; flex: 0 0 auto; gap: 8px; color: inherit; font: inherit; }
.bar a { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; min-height: 36px; min-width: 64px; padding: 4px 16px;
  border: 1px solid #fff; border-radius: 6px; color: #fff; background: transparent; font: inherit; text-decoration: none; cursor: pointer; }
.bar a.publish { background: #f59e0b; border-color: #f59e0b; color: #111827; }
.bar a:focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
`;

/**
 * The bar for a page in `locale`, for the store `storeId`, as HTML to put straight after the body's opening tag.
 * `building`: the page is a live snapshot of a running build (spec 11.8), which is neither publishable nor discardable yet,
 * so the bar says «يُبنى الآن» and draws neither button.
 */
export function previewBarHtml(input: { readonly urls: UrlConfig; readonly storeId: string; readonly locale: Locale; readonly building?: boolean }): string {
  const words = WORDS[input.locale];
  const dir = input.locale === 'ar' ? 'rtl' : 'ltr';
  return (
    `<${PREVIEW_BAR_TAG} style="${HOST_STYLE}"><template shadowrootmode="open"><style>${SHADOW_CSS}</style>` +
    `<div class="bar" data-bar${input.building === true ? ' data-building' : ''} dir="${dir}" lang="${input.locale}" role="region" aria-label="${words.label}">` +
    `<span class="text">${input.building === true ? words.building : words.sentence}</span>` +
    (input.building === true ? '' : `<span class="actions"><a class="publish" href="${barLink(input.urls, input.storeId, 'publish')}" target="_top" rel="noopener">${words.publish}</a>` +
    `<a class="discard" href="${barLink(input.urls, input.storeId, 'discard')}" target="_top" rel="noopener">${words.discard}</a></span>`) +
    `</div></template></${PREVIEW_BAR_TAG}>`
  );
}

/** The page with the bar right after its `<body ...>` tag; a page with no body tag gets it first. */
export function withPreviewBar(html: string, bar: string): string {
  const open = /<body\b[^>]*>/iu.exec(html);
  if (open === null) return bar + html;
  const at = open.index + open[0].length;
  return html.slice(0, at) + bar + html.slice(at);
}
