// Engine tags with a body: paginate, form, style, and schema (docs/spec/theme-liquid.md).
import { evalQuotedToken, evalToken, Tag, TypeGuards, type Context, type Emitter, type Liquid, type Parser, type TagToken, type Template, type TopLevelToken, type ValueToken } from 'liquidjs';
import { FORM_TYPES, type FormType } from '../../domain/contract.ts';
import { clampSize, envOf, pageNumber, type RenderEnv } from './env.ts';
import { escapeHtml, SafeHtml } from './safe.ts';

/** The templates between this tag and its `end<name>` tag. */
export function parseBody(tagToken: TagToken, remain: TopLevelToken[], parser: Parser, end: string): Template[] {
  const body: Template[] = [];
  for (let token = remain.shift(); token !== undefined; token = remain.shift()) {
    if (TypeGuards.isTagToken(token) && token.name === end) return body;
    body.push(parser.parseToken(token, remain));
  }
  throw new Error(`tag ${tagToken.getText()} not closed`);
}

/** `{% capture x %}`: what was captured is already escaped, so it is kept as safe HTML and not escaped again. */
export class CaptureTag extends Tag {
  private readonly variable: string;
  private readonly body: Template[];

  constructor(token: TagToken, remain: TopLevelToken[], liquid: Liquid, parser: Parser) {
    super(token, remain, liquid);
    const name = this.tokenizer.readIdentifier().content;
    if (name === '') throw new Error('capture: expected a variable name');
    this.variable = name;
    this.body = parseBody(token, remain, parser, 'endcapture');
  }

  *render(ctx: Context): Generator<unknown, void, unknown> {
    const html: unknown = yield this.liquid.renderer.renderTemplates(this.body, ctx);
    ctx.bottom()[this.variable] = new SafeHtml(String(html));
  }
}

/** `{% schema %}` is data for the editor: kept as text, never rendered. */
export class SchemaTag extends Tag {
  readonly text: string;

  constructor(token: TagToken, remain: TopLevelToken[], liquid: Liquid) {
    super(token, remain, liquid);
    const parts: string[] = [];
    for (let next = remain.shift(); next !== undefined; next = remain.shift()) {
      if (TypeGuards.isTagToken(next) && next.name === 'endschema') {
        this.text = parts.join('');
        return;
      }
      parts.push(next.getText());
    }
    throw new Error(`tag ${token.getText()} not closed`);
  }

  render(): void {}
}

export class StyleTag extends Tag {
  private readonly body: Template[];

  constructor(token: TagToken, remain: TopLevelToken[], liquid: Liquid, parser: Parser) {
    super(token, remain, liquid);
    this.body = parseBody(token, remain, parser, 'endstyle');
  }

  *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    emitter.write('<style>');
    yield this.liquid.renderer.renderTemplates(this.body, ctx, emitter);
    emitter.write('</style>');
  }
}

const FORM_ACTIONS: Readonly<Record<FormType, string>> = {
  cart_add: '/cart/add',
  cart_update: '/cart/update',
  cart_contact: '/cart/contact',
  checkout: '/checkout',
  contact: '/contact',
  newsletter: '/newsletter',
};

const isFormType = (name: string): name is FormType => FORM_TYPES.some((t) => t === name);

/**
 * The decoy field of the forms the content module receives (spec 9.5): the name is the one it checks
 * (`HONEYPOT_FIELD`, held equal by test/themes/form-honeypot.test.ts), so a program that fills every input is
 * turned away. Hidden from the eye by the usual clipped box and from a reader and the keyboard by
 * `aria-hidden` and `tabindex`; never `type="hidden"` or `display:none`, which a program skips. The box has no
 * offset, so it makes nothing to scroll to in either direction of writing.
 */
const DECOY_FIELD =
  '<div aria-hidden="true" style="position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap">' +
  '<input type="text" style="width:1px;height:1px;padding:0;border:0" name="website_url" value="" tabindex="-1" autocomplete="off"></div>';

const FORMS_WITH_DECOY: readonly FormType[] = ['contact', 'newsletter'];

/** `{% form 'cart_add', product %}`: a post form the engine owns, with its type field. */
export class FormTag extends Tag {
  private readonly type: FormType;
  /** What the form is for: the product of `{% form 'cart_add', product %}`. */
  private readonly subject: ValueToken | undefined;
  private readonly body: Template[];

  constructor(token: TagToken, remain: TopLevelToken[], liquid: Liquid, parser: Parser) {
    super(token, remain, liquid);
    const quoted = this.tokenizer.readQuoted();
    const name = quoted === undefined ? '' : evalQuotedToken(quoted);
    if (!isFormType(name)) throw new Error(`form: unknown form type "${name}" (allowed: ${FORM_TYPES.join(', ')})`);
    this.type = name;
    this.tokenizer.skipBlank();
    if (this.tokenizer.peek() === ',') {
      this.tokenizer.advance();
      this.subject = this.tokenizer.readValue();
    }
    this.body = parseBody(token, remain, parser, 'endform');
  }

  *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    const type = escapeHtml(this.type);
    // An add-to-cart form says which product it adds: the gate tells the product page's own form from the forms of
    // the cards beside it by this, and by nothing a theme's class names could say (b7).
    const subject: unknown = this.type === 'cart_add' && this.subject !== undefined ? yield evalToken(this.subject, ctx) : undefined;
    const handle: unknown = typeof subject === 'object' && subject !== null ? Reflect.get(subject, 'handle') : undefined;
    const product = typeof handle === 'string' && handle !== '' ? ` data-product-handle="${escapeHtml(handle)}"` : '';
    emitter.write(
      `<form method="post" action="${FORM_ACTIONS[this.type]}" data-form-type="${type}"${product}>` +
        `<input type="hidden" name="form_type" value="${type}">` +
        (FORMS_WITH_DECOY.includes(this.type) ? DECOY_FIELD : ''),
    );
    // The door sends the shopper back with `?form=<type>&sent=1` once it has taken the form (routes.ts keeps just that of the query).
    const query = envOf(ctx).request.query;
    const posted = query['form'] === this.type && query['sent'] === '1';
    ctx.push({ form: { type: this.type, errors: [], posted_successfully: posted } });
    try {
      yield this.liquid.renderer.renderTemplates(this.body, ctx, emitter);
    } finally {
      ctx.pop();
    }
    emitter.write('</form>');
  }
}

function pageUrl(env: RenderEnv, page: number): string {
  const params = new URLSearchParams(env.request.query);
  params.set('page', String(page));
  params.sort();
  return `${env.request.path}?${params.toString()}`;
}

/** The `paginate` object: counts, neighbours and a windowed list of page links. */
export function paginateObject(env: RenderEnv, page: number, size: number, total: number): Record<string, unknown> {
  const pages = Math.max(1, Math.ceil(total / size));
  const shown = new Set([1, pages, ...[-2, -1, 0, 1, 2].map((d) => page + d)]);
  const numbers = [...shown].filter((n) => n >= 1 && n <= pages).toSorted((a, b) => a - b);
  const parts: Record<string, unknown>[] = [];
  numbers.forEach((n, index) => {
    const before = numbers[index - 1];
    if (before !== undefined && n - before > 1) parts.push({ title: '…', url: undefined, is_link: false, current: false });
    parts.push({ title: String(n), url: pageUrl(env, n), is_link: n !== page, current: n === page });
  });
  const link = (n: number, title: string): Record<string, unknown> => ({ title, url: pageUrl(env, n), is_link: true, current: false });
  return {
    current_page: page,
    page_size: size,
    pages,
    items: total,
    previous: page > 1 ? link(page - 1, String(page - 1)) : undefined,
    next: page < pages ? link(page + 1, String(page + 1)) : undefined,
    parts,
  };
}

/**
 * `{% paginate <list> by <n> %}`: the list is read under this page and size, so
 * the data source returns one page, and `paginate` describes it. The size may
 * be a variable; it is clamped to 1..48.
 */
export class PaginateTag extends Tag {
  private readonly target: ValueToken;
  private readonly size: ValueToken;
  private readonly body: Template[];

  constructor(token: TagToken, remain: TopLevelToken[], liquid: Liquid, parser: Parser) {
    super(token, remain, liquid);
    this.target = this.tokenizer.readValueOrThrow();
    this.tokenizer.skipBlank();
    if (this.tokenizer.readIdentifier().content !== 'by') throw new Error('paginate: expected "by" after the list');
    this.tokenizer.skipBlank();
    this.size = this.tokenizer.readValueOrThrow();
    this.body = parseBody(token, remain, parser, 'endpaginate');
  }

  *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    const env = envOf(ctx);
    const size = clampSize(Number(yield evalToken(this.size, ctx)));
    const page = pageNumber(env.request.query.page);
    env.pushPaging({ page, size });
    try {
      const list = yield evalToken(this.target, ctx);
      const total = typeof list === 'object' && list !== null ? env.totals.get(list) : undefined;
      const count = total ?? (Array.isArray(list) ? list.length : 0);
      ctx.push({ paginate: paginateObject(env, page, size, count) });
      try {
        yield this.liquid.renderer.renderTemplates(this.body, ctx, emitter);
      } finally {
        ctx.pop();
      }
    } finally {
      env.popPaging();
    }
  }
}
