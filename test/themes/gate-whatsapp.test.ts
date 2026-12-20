// The one address a theme may link to off the platform (spec 10.5, 11.5 b9): WhatsApp's
// own `https://wa.me/<number>` as the target of a plain link. Nothing near it is allowed:
// another host that starts the same, another scheme, another attribute or tag.
import { describe, expect, it } from 'vitest';
import type { GateInput } from '../../src/modules/themes/application/gate/types.ts';
import { createStaticChecks } from '../../src/modules/themes/infra/gate/static-checks.ts';
import { baseTheme, prependTo } from './fixtures/gate/helpers.ts';

const checks = createStaticChecks();
const base: GateInput = await baseTheme();
const inHero = (liquid: string): GateInput => prependTo(base, 'sections/hero.liquid', liquid);
const codes = (theme: GateInput): string[] => checks.b9(theme).map((p) => p.code);

describe('b9 and the WhatsApp link', () => {
  it.each([
    ['a plain link with a number', '<a href="https://wa.me/97450000000">w</a>'],
    ['a link whose number and text are output', '<a href="https://wa.me/{{ shop.whatsapp_digits }}?text={{ \'x\' | url_encode }}" rel="noopener">w</a>'],
    ['the host in capitals', '<a href="HTTPS://WA.ME/97450000000">w</a>'],
  ])('accepts %s', (_name, html) => {
    expect(codes(inHero(html))).toEqual([]);
  });

  it.each([
    ['a host that only starts with wa.me', '<a href="https://wa.me.evil.test/1">w</a>'],
    ['a user part naming another host', '<a href="https://wa.me@evil.test/1">w</a>'],
    ['a backslash after the host', '<a href="https://wa.me\\@evil.test/1">w</a>'],
    ['plain http', '<a href="http://wa.me/1">w</a>'],
    ['a protocol-relative address', '<a href="//wa.me/1">w</a>'],
    ['another WhatsApp host', '<a href="https://api.whatsapp.com/send?phone=1">w</a>'],
    ['wa.me with no path', '<a href="https://wa.me">w</a>'],
    ['a form that posts to it', '<form action="https://wa.me/1" method="post"></form>'],
    ['an image from it', '<img src="https://wa.me/1.png" alt="">'],
    ['a link on another tag', '<area href="https://wa.me/1">'],
    ['a ping to it', '<a href="/x" ping="https://wa.me/1">w</a>'],
  ])('still refuses %s', (_name, html) => {
    expect(codes(inHero(html))).toContain('b9.external_url');
  });
});
