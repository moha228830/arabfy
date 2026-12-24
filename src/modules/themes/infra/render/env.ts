// Per-render state (spec §11.6): the data source, the load budget, the paging
// of the list being read, and the memo that makes a repeated read one load.
// liquidjs re-runs a getter on every access, so every load goes through a Memo.
import type { Context } from 'liquidjs';
import { LIMITS, type Locale } from '../../domain/contract.ts';
import type { RenderRequest } from '../../domain/render-types.ts';
import type { PageRequest, Paginated, ShopView, StorefrontData } from '../../domain/storefront-data.ts';
import { RenderAbort } from './errors.ts';
import type { Obj } from './theme-files.ts';

/** What the page needs from the theme, so tags and filters need not import the engine. */
export interface ThemeAccess {
  readonly themeVersionId: string;
  /** Global theme settings (`settings.*`), their per-language text taken for `locale`. */
  settings(locale: Locale): Obj;
  /** The locale file as a nested object. */
  translations(locale: Locale): unknown;
  /** True when a template reads `collections` as a whole list (not only by handle). */
  readonly usesBareCollections: boolean;
  /** True when a template reads `.suggested` itself: the engine then adds no badge to a suggestion's title. */
  readonly readsSuggested: boolean;
}

/** What a render needs from its request: everything but the theme's files, which the engine already holds. */
export type RenderInput = Omit<RenderRequest, 'files'>;

export interface PagingSpec {
  readonly page: number;
  readonly size: number;
}

export function clampSize(size: number): number {
  return Number.isFinite(size) ? Math.min(Math.max(Math.trunc(size), 1), LIMITS.itemsPerPage) : LIMITS.itemsPerPage;
}

export function pageNumber(text: string | undefined): number {
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= 100_000 ? n : 1;
}

/** One kind of load, remembered by key. A new key is a real load and costs budget. */
export class Memo<T> {
  private readonly map = new Map<string, Promise<T>>();
  private readonly env: RenderEnv;

  constructor(env: RenderEnv) {
    this.env = env;
  }

  get(key: string, run: () => Promise<T>): Promise<T> {
    const hit = this.map.get(key);
    if (hit !== undefined) return hit;
    this.env.charge();
    const pending = run();
    // A getter may be read and never awaited; the failure still reaches an awaiter.
    pending.catch(() => undefined);
    this.map.set(key, pending);
    return pending;
  }
}

export class RenderEnv {
  readonly request: RenderInput;
  readonly data: StorefrontData;
  readonly theme: ThemeAccess;
  queries = 0;
  /** Set when the budget was passed, whatever liquidjs made of the error. */
  exceeded: number | undefined;
  /** Nesting of render and section tags (LIMITS.renderDepth). */
  depth = 0;
  sectionRenderer: SectionRenderer | undefined = undefined;
  /** Totals of the lists handed to the template, for `paginate`. */
  readonly totals = new WeakMap<object, number>();
  readonly shopMemo = new Memo<ShopView>(this);
  readonly objects = new Memo<Obj | undefined>(this);
  readonly lists = new Memo<unknown[]>(this);
  private readonly paging: PagingSpec[] = [];

  constructor(request: RenderInput, data: StorefrontData, theme: ThemeAccess) {
    this.request = request;
    this.data = data;
    this.theme = theme;
  }

  /**
   * What a suggestion's title reads as. A theme that draws its own badge from `.suggested` gets the plain title;
   * any other theme gets «مقترح · » / "Suggested · " in front of it, so the marker shows whatever the theme prints.
   */
  titleOf(title: string, suggested: boolean | undefined): string {
    if (suggested !== true || this.theme.readsSuggested) return title;
    return `${this.request.locale === 'ar' ? 'مقترح' : 'Suggested'} · ${title}`;
  }

  charge(): void {
    this.queries += 1;
    if (this.queries > LIMITS.queriesPerPage) {
      this.exceeded = this.queries;
      throw new RenderAbort({ kind: 'budget', queries: this.queries });
    }
  }

  shop(): Promise<ShopView> {
    return this.shopMemo.get('shop', () => this.data.shop());
  }

  activePaging(): PagingSpec {
    return this.paging.at(-1) ?? { page: 1, size: LIMITS.itemsPerPage };
  }

  pushPaging(spec: PagingSpec): void {
    this.paging.push(spec);
  }

  popPaging(): void {
    this.paging.pop();
  }

  /** A list read under the paging in force; its total is kept for `paginate`. */
  list<V>(key: string, fetch: (page: PageRequest) => Promise<Paginated<V>>, map: (item: V) => unknown): Promise<unknown[]> {
    const { page, size } = this.activePaging();
    return this.lists.get(`${key}|${page}|${size}`, async () => {
      const result = await fetch({ page, pageSize: size });
      const items = result.items.map(map);
      this.totals.set(items, result.total);
      return items;
    });
  }
}

// disposable-cache: keyed by the render's own globals object, lives as long as the render
const envs = new WeakMap<object, RenderEnv>();

/** The env is found through the globals object, which every spawned context shares. */
export function registerEnv(globals: object, env: RenderEnv): void {
  envs.set(globals, env);
}

export function envOf(ctx: Context): RenderEnv {
  const env = envs.get(ctx.globals);
  if (env === undefined) throw new Error('render environment missing');
  return env;
}

/** Renders sections for tags that sit in the layout (`{% section %}`); set by the page composer. */
export interface SectionRenderer {
  renderStatic(ctx: Context, name: string): Promise<string>;
}
