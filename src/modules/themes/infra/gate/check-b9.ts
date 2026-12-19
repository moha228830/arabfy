// b9, outside the platform (spec §11.5): no inline script, no event-handler
// attribute, no `javascript:` URL and no URL to another host in a template; no
// eval, service worker or string timer in JavaScript; no `@import` or `url()`
// to another site in CSS. The CSP refuses every one of these in the browser
// too; this is the earlier answer, with the file and the line.
import type { GateProblem } from '../../domain/gate-types.ts';
import type { GateTheme } from '../../application/gate/types.ts';
import { scanCss } from './css-scan.ts';
import { scanHtml, type HtmlFindingKind } from './html-scan.ts';
import { scanJs, type JsFindingKind } from './js-scan.ts';
import { extensionOf, problem } from './problem.ts';
import { modelOf } from './theme-model.ts';

const HTML_MESSAGES: Readonly<Record<HtmlFindingKind, { code: string; en: (d: string) => string; ar: (d: string) => string }>> = {
  inline_script: { code: 'b9.inline_script', en: () => 'an inline <script> is not allowed. Put the code in a file under assets/ and load it with script_tag.', ar: () => 'السكربت المضمَّن <script> ممنوع. ضع الكود في ملف داخل assets/ وحمّله بـ script_tag.' },
  event_attribute: { code: 'b9.event_attribute', en: (d) => `an event-handler attribute (${d}) is not allowed. Attach the handler from a file under assets/.`, ar: (d) => `خاصية الحدث (${d}) ممنوعة. اربط المعالج من ملف داخل assets/.` },
  javascript_url: { code: 'b9.javascript_url', en: (d) => `a javascript: URL is not allowed (${d}).`, ar: (d) => `الرابط javascript: ممنوع (${d}).` },
  external_url: { code: 'b9.external_url', en: (d) => `a URL to another site is not allowed (${d}). Use a file of the theme or the platform's media.`, ar: (d) => `الرابط إلى موقع آخر ممنوع (${d}). استعمل ملفًا من الثيم أو وسائط المنصة.` },
  css_external: { code: 'b9.css_external', en: (d) => `CSS must not load from another site (${d}).`, ar: (d) => `لا يجوز أن يحمّل CSS من موقع آخر (${d}).` },
};

const JS_MESSAGES: Readonly<Record<JsFindingKind, { code: string; en: (d: string) => string; ar: (d: string) => string }>> = {
  eval: { code: 'b9.js_eval', en: (d) => `${d} runs code that is not in the file, and is not allowed.`, ar: (d) => `${d} ينفّذ كودًا ليس في الملف وهو ممنوع.` },
  service_worker: { code: 'b9.js_service_worker', en: (d) => `${d}: a theme must not register a service worker.`, ar: (d) => `${d}: لا يجوز للثيم تسجيل عامل خدمة (Service Worker).` },
  string_timer: { code: 'b9.js_string_timer', en: () => 'setTimeout/setInterval with a string runs it as code; pass a function instead.', ar: () => 'تمرير نص إلى setTimeout أو setInterval ينفّذه ككود؛ مرّر دالة بدلًا منه.' },
};

export function checkExternal(theme: GateTheme): GateProblem[] {
  const out: GateProblem[] = [];
  for (const file of modelOf(theme).liquidFiles) {
    for (const f of scanHtml(file.scan.skeleton)) {
      const m = HTML_MESSAGES[f.kind];
      out.push(problem(m.code, file.path, m.en(f.detail), m.ar(f.detail), f.line));
    }
  }
  for (const [path, text] of Object.entries(theme.files)) {
    const extension = extensionOf(path);
    if (extension === '.js') {
      for (const f of scanJs(text)) {
        const m = JS_MESSAGES[f.kind];
        out.push(problem(m.code, path, m.en(f.detail), m.ar(f.detail), f.line));
      }
    } else if (extension === '.css') {
      for (const f of scanCss(text)) {
        const m = HTML_MESSAGES.css_external;
        out.push(problem(m.code, path, m.en(f.detail), m.ar(f.detail), f.line));
      }
    }
  }
  return out;
}
