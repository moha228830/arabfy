// Engine tags that render other files: `section`, `sections`, and the nesting
// guard around the built-in `render` (docs/spec/theme-liquid.md, spec §11.6).
import { evalQuotedToken, Tag, type Context, type Emitter, type Liquid, type Parser, type TagToken, type Tokenizer, type TopLevelToken } from 'liquidjs';
import { LIMITS } from '../../domain/contract.ts';
import { envOf } from './env.ts';
import { liquidAbort } from './errors.ts';

function readNames(token: TagToken, tokenizer: Tokenizer): string[] {
  const names: string[] = [];
  for (;;) {
    tokenizer.skipBlank();
    const quoted = tokenizer.readQuoted();
    if (quoted === undefined) throw new Error(`${token.name}: expected a quoted section name in ${token.getText()}`);
    names.push(evalQuotedToken(quoted));
    tokenizer.skipBlank();
    if (tokenizer.peek() !== ',') return names;
    tokenizer.advance();
  }
}

abstract class StaticSectionsTag extends Tag {
  private readonly names: readonly string[];

  constructor(token: TagToken, remain: TopLevelToken[], liquid: Liquid, many: boolean) {
    super(token, remain, liquid);
    const names = readNames(token, this.tokenizer);
    if (!many && names.length !== 1) throw new Error(`${token.name} takes one section name`);
    this.names = names;
  }

  *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    const renderer = envOf(ctx).sectionRenderer;
    if (renderer === undefined) throw liquidAbort(`${this.name}: sections can only be rendered inside a page`);
    for (const name of this.names) emitter.write(yield renderer.renderStatic(ctx, name));
  }
}

/** `{% section 'header' %}`: a fixed section; its settings come from settings_data.json. */
export class SectionTag extends StaticSectionsTag {
  constructor(token: TagToken, remain: TopLevelToken[], liquid: Liquid) {
    super(token, remain, liquid, false);
  }
}

/** `{% sections 'a', 'b' %}`: several fixed sections in a row. */
export class SectionsTag extends StaticSectionsTag {
  constructor(token: TagToken, remain: TopLevelToken[], liquid: Liquid) {
    super(token, remain, liquid, true);
  }
}

const QUOTED_NAME = /^\s*(?:'[^'{}]*'|"[^"{}]*")/u;

type TagClass = Liquid['tags'][string];

/** The built-in `render` with a nesting limit (LIMITS.renderDepth), so a snippet cannot recurse for ever. */
export function depthLimitedRender(builtin: TagClass): TagClass {
  return class DepthLimitedRender extends Tag {
    private readonly inner: Tag;

    constructor(token: TagToken, remain: TopLevelToken[], liquid: Liquid, parser: Parser) {
      super(token, remain, liquid);
      // Only a quoted literal: a variable or a `{{ }}` template would let a theme build the name.
      if (!QUOTED_NAME.test(token.args)) throw new Error("render: the snippet name must be a quoted string, e.g. {% render 'name' %}");
      this.inner = new builtin(token, remain, liquid, parser);
    }

    *render(ctx: Context, emitter: Emitter): Generator<unknown, void, unknown> {
      const env = envOf(ctx);
      env.depth += 1;
      try {
        if (env.depth > LIMITS.renderDepth) {
          throw liquidAbort(`render: includes nested deeper than ${LIMITS.renderDepth} levels (nesting depth limit)`);
        }
        yield this.inner.render(ctx, emitter);
      } finally {
        env.depth -= 1;
      }
    }
  };
}
