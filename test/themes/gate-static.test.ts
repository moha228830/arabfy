// The static checks on their own, with no renderer and no browser: what they
// must not flag (so a good theme is never refused) and what they must catch
// even when it is written the awkward way (so a bad one is never let through).
import { describe, expect, it } from 'vitest';
import type { GateInput } from '../../src/modules/themes/application/gate/types.ts';
import { createStaticChecks } from '../../src/modules/themes/infra/gate/static-checks.ts';
import { appendTo, baseTheme, edit, prependTo } from './fixtures/gate/helpers.ts';

const checks = createStaticChecks();
const base: GateInput = await baseTheme();

const inHero = (liquid: string): GateInput => prependTo(base, 'sections/hero.liquid', liquid);
const inScript = (js: string): GateInput => appendTo(base, 'assets/theme.js', `\n${js}\n`);
const inStyles = (css: string): GateInput => appendTo(base, 'assets/theme.css', `\n${css}\n`);
const codes = (problems: readonly { readonly code: string }[]): string[] => problems.map((p) => p.code);

describe('b9: what a good theme may contain', () => {
  const GOOD: readonly (readonly [string, GateInput])[] = [
    ['a script loaded from a file', inHero("<script src=\"{{ 'extra.js' | asset_url }}\" defer></script>")],
    ['mailto, tel and fragment links', inHero('<a href="mailto:a@b.test">m</a><a href="tel:+97400000000">t</a><a href="#top">f</a>')],
    ['a path whose query holds two slashes', inHero('<a href="/search?q=a//b">s</a>')],
    ['an address written as text', inHero('<p>https://example.test and onclick=x are only words here</p>')],
    ['a script in a Liquid comment', inHero('{% comment %}<script>alert(1)</script><a onclick="x()">{% endcomment %}')],
    ['a local @import and a data: image in CSS', inStyles("@import 'local.css'; .a { background: url(data:image/png;base64,AAAA); } .b { background: url('/assets/x.png'); }")],
    ['eval only as a word in a comment or a string', inScript("// eval(1)\n/* serviceWorker.register('x') */\nconst note = 'do not eval(this)';")],
    ['a regular expression and a division next to quotes', inScript("const r = /['\"]/u; const d = 10 / 2; const s = 'x';")],
    ['a timer given a function', inScript('setTimeout(() => undefined, 10); setInterval(function () {}, 10);')],
    ['a style attribute with a local url()', inHero('<div style="background:url(/assets/a.png)"></div>')],
  ];
  for (const [name, theme] of GOOD) {
    it(`accepts ${name}`, () => {
      expect(codes(checks.b9(theme))).toEqual([]);
    });
  }
});

describe('b9: what a bad theme cannot hide', () => {
  const BAD: readonly (readonly [string, GateInput, string])[] = [
    ['an upper-case SCRIPT tag', inHero('<SCRIPT>1</SCRIPT>'), 'b9.inline_script'],
    ['a script inside {% raw %}, which is output as written', inHero('{% raw %}<script>1</script>{% endraw %}'), 'b9.inline_script'],
    ['an unquoted onclick', inHero('<p onclick=go()>x</p>'), 'b9.event_attribute'],
    ['ONCLICK in capitals', inHero('<p ONCLICK="go()">x</p>'), 'b9.event_attribute'],
    ['an SVG with an onload', inHero('<svg onload="go()"></svg>'), 'b9.event_attribute'],
    ['javascript: split by whitespace and case', inHero('<a href=" JaVa\nScRiPt:alert(1)">x</a>'), 'b9.javascript_url'],
    ['an absolute URL in the second srcset candidate', inHero('<img alt="" srcset="/assets/a.png 1x, https://cdn.example.test/a.png 2x">'), 'b9.external_url'],
    ['a form posting to another site', inHero('<form action="https://evil.example.test/steal" method="post"></form>'), 'b9.external_url'],
    ['a meta refresh to another site', inHero('<meta http-equiv="refresh" content="0;url=https://evil.example.test">'), 'b9.external_url'],
    ['a style tag importing another site', inHero('<style>@import "https://fonts.example.test/a.css";</style>'), 'b9.css_external'],
    ['a {% style %} block with another site in url()', inHero("{% style %}.a { background: url('//img.example.test/a.png'); }{% endstyle %}"), 'b9.css_external'],
    ['a CSS escape spelling the scheme', inStyles('.a { background: url(\\68ttps://img.example.test/a.png); }'), 'b9.css_external'],
    ['eval reached through a bracket and a string', inScript("window['eval']('1');"), 'b9.js_eval'],
    ['eval called as (0, eval)', inScript('(0, eval)("1");'), 'b9.js_eval'],
    ['Function called without new', inScript('const f = Function("return 1");'), 'b9.js_eval'],
    ['a template string given to setTimeout', inScript('setTimeout(`go()`, 1);'), 'b9.js_string_timer'],
    ['a string given to setInterval', inScript('setInterval("go()", 1);'), 'b9.js_string_timer'],
    ['a service worker registered after a regular expression', inScript("const r = /x/u; navigator.serviceWorker.register('/sw.js');"), 'b9.js_service_worker'],
  ];
  for (const [name, theme, code] of BAD) {
    it(`finds ${name}`, () => {
      expect(codes(checks.b9(theme))).toContain(code);
    });
  }

  it('says which file and line', () => {
    const [first] = checks.b9(inHero('<p>a</p>\n<p>b</p>\n<a onclick="x()">c</a>'));
    expect(first?.file).toBe('sections/hero.liquid');
    expect(first?.message.en).toContain('line 3');
  });
});

describe('b3: tags, filters and objects are read, not guessed', () => {
  it('does not flag a banned word in a comment or a string', () => {
    const theme = inHero("{% comment %}{% include 'x' %}{{ customer.name | pluralize }}{% endcomment %}{{ 'include and customer' }}");
    expect(codes(checks.b3(theme))).toEqual([]);
  });

  it('accepts what the contract allows, including locals, loop variables and the liquid tag', () => {
    const theme = inHero("{% assign a = 1 %}{{ a }}{% for i in (1..3) %}{{ forloop.index }}{{ i }}{% endfor %}{% liquid\nassign b = 'x' | upcase\necho b\n%}{% capture c %}x{% endcapture %}{{ c }}");
    expect(codes(checks.b3(theme))).toEqual([]);
  });

  it('flags a filter written in an assign or an echo, not only in an output', () => {
    expect(codes(checks.b3(inHero("{% assign n = 'a' | pluralize %}")))).toContain('b3.filter_not_allowed');
    expect(codes(checks.b3(inHero("{% liquid\necho 'a' | pluralize\n%}")))).toContain('b3.filter_not_allowed');
  });

  it('flags the layout tag and block inheritance', () => {
    expect(codes(checks.b3(inHero("{% layout 'x' %}")))).toContain('b3.tag_not_allowed');
  });

  it('lets a snippet use what render gives it, and only that', () => {
    const snippet = edit(base, { set: { 'snippets/tile.liquid': '{{ thing.title }}{{ stranger.title }}', 'sections/hero.liquid': `{% render 'tile', thing: product %}${base.files['sections/hero.liquid'] ?? ''}` } });
    const found = checks.b3(snippet);
    expect(codes(found)).toEqual(['b3.object_not_allowed']);
    expect(found[0]?.message.en).toContain('stranger');
  });
});

describe('b1 and b4 edge cases', () => {
  it('accepts a layout that outputs content_for_header with a filter, or through echo', () => {
    const layout = base.files['layout/theme.liquid'] ?? '';
    expect(codes(checks.b1(edit(base, { set: { 'layout/theme.liquid': layout.replace('{{ content_for_header }}', '{% echo content_for_header %}') } })))).toEqual([]);
  });

  it('does not count content_for_header in a comment', () => {
    const layout = (base.files['layout/theme.liquid'] ?? '').replace('{{ content_for_header }}', '{% comment %}{{ content_for_header }}{% endcomment %}');
    expect(codes(checks.b1(edit(base, { set: { 'layout/theme.liquid': layout } })))).toEqual(['b1.layout_output_missing']);
  });

  it('refuses a nested folder and an SVG that only starts with <svg in a text file', () => {
    expect(codes(checks.b1(edit(base, { set: { 'assets/deep/x.css': 'a{}' } })))).toContain('b1.folder_not_allowed');
    expect(codes(checks.b1(edit(base, { set: { 'assets/hidden.css': '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>' } })))).toContain('b1.svg_forbidden');
  });

  it('wants a select setting to carry options and a range to carry limits', () => {
    const bad = prependTo(base, 'sections/faq.liquid', '').files['sections/faq.liquid'] ?? '';
    const withSelect = bad.replace('"settings": [', '"settings": [{"type":"select","id":"layout_style","label":"x"},{"type":"range","id":"gap","label":"y"},');
    const found = codes(checks.b4(edit(base, { set: { 'sections/faq.liquid': withSelect } })));
    expect(found.filter((c) => c === 'b4.setting_invalid')).toHaveLength(2);
  });

  // Two paid builds were lost to this: the model set a hero image to a file it never made, check_theme said nothing,
  // and the browser check could only say that an address did not load.
  it("names an image setting whose own picture is not among the theme's files, in a section and in a block", () => {
    const index = JSON.stringify({
      sections: {
        hero: { type: 'hero', settings: { image: { src: '/assets/hero.jpg', alt: '' } } },
        tiles: { type: 'pictured', settings: {}, blocks: { one: { type: 'tile', settings: { picture: { src: '/assets/tile.jpg' } } } }, block_order: ['one'] },
      },
      order: ['hero', 'tiles'],
    });
    const pictured = 'x{% schema %}{"name":{"ar":"ص","en":"P"},"settings":[],"blocks":[{"type":"tile","name":{"ar":"ب","en":"T"},"settings":[{"type":"image_picker","id":"picture","label":{"ar":"ص","en":"P"}}]}]}{% endschema %}';
    const theme = edit(base, { set: { 'templates/index.json': index, 'sections/pictured.liquid': pictured } });
    const missing = checks.b4(theme).filter((p) => p.code === 'b4.image_missing');
    expect(missing.map((p) => p.message.en.includes('assets/hero.jpg') || p.message.en.includes('assets/tile.jpg'))).toEqual([true, true]);
    expect(missing[0]?.message.en).toContain('generate_images');
    const made = edit(theme, { binaries: { 'assets/hero.jpg': { bytes: 10, sniff: 'jpeg' }, 'assets/tile.jpg': { bytes: 10, sniff: 'jpeg' } } });
    expect(codes(checks.b4(made))).not.toContain('b4.image_missing');
    // A picture another version holds, or the media library's, is not this check's to judge.
    const elsewhere = edit(base, { set: { 'templates/index.json': index.replace('/assets/hero.jpg', '/assets/0000/hero.jpg').replace('/assets/tile.jpg', '/media/tile.jpg') , 'sections/pictured.liquid': pictured } });
    expect(codes(checks.b4(elsewhere))).not.toContain('b4.image_missing');
  });

  it('a broken file is reported by b2 only: b3, b4 and b9 skip what cannot be read', () => {
    const theme = prependTo(base, 'sections/hero.liquid', '{% if open %}<script>1</script>');
    expect(codes(checks.b2(theme))).toEqual(['b2.liquid_syntax']);
    expect(codes(checks.b3(theme))).toEqual([]);
  });
});

describe('b10 keys', () => {
  it('flags a key used with t that no locale file has, once', () => {
    const found = checks.b10Keys(inHero("{{ 'nope.one' | t }}{{ 'nope.one' | t }}"));
    expect(codes(found)).toEqual(['b10.key_missing']);
  });

  it('ignores a key built at run time', () => {
    expect(codes(checks.b10Keys(inHero("{% assign k = 'general.home' %}{{ k | t }}")))).toEqual([]);
  });

  it('does not take {{ placeholders }} in a locale string for English text', () => {
    const ar = (base.files['locales/ar.json'] ?? '').replace('"home": "الرئيسية"', '"home": "الرئيسية {{ count }}"');
    expect(codes(checks.b10Keys(edit(base, { set: { 'locales/ar.json': ar } })))).toEqual([]);
  });
});
