// Serving one storefront page (spec 11.3, 11.4, 11.6, 11.7): host to store,
// route to template, version to files, the engine's head, the render, and
// every way it can go wrong as a page the engine writes. The page cache of m5
// wraps `renderPage`: its key is the store, the revision, the path, the locale
// and the query, and a hit skips straight to `respond`.
import { createHash } from 'node:crypto';
import { isAppError } from '../../../../kernel/errors.ts';
import { classifyHost, normalizeHostHeader } from '../../../../kernel/http/hosts.ts';
import { mediaOrigin } from '../../../../kernel/http/urls.ts';
import { languageChoice } from '../../../../kernel/http/language.ts';
import { LIMITS, type Locale } from '../../domain/contract.ts';
import type { CartSnapshot, RenderFailure } from '../../domain/render-types.ts';
import type { ThemeSource } from '../../domain/render-types.ts';
import type { EnginePageKind } from './engine-pages.ts';
import { buildContentForHeader, type HeadSubject } from './head.ts';
import type { HeadFacts, LocalizedText } from './ports.ts';
import { carryLanguage } from './localize.ts';
import type { HotPath } from './hot-path.ts';
import { pageCacheKey } from './page-cache.ts';
import { pausedResponse } from './paused-page.ts';
import { matchRoute } from './routes.ts';
import { engineResponse, redirectResponse, resolveTarget, RETRY_AFTER_SECONDS, type Target } from './target.ts';
import { bridgeTag } from './preview-bridge.ts';
import { previewBarHtml, withPreviewBar } from './preview-bar.ts';
import type { LiveEntry, LiveSnapshot } from './live-snapshot.ts';
import type { PageRequest, PageResponse, StorefrontDeps } from './types.ts';


function pick(locale: Locale, text: LocalizedText): string {
  const [first, second] = locale === 'ar' ? [text.ar, text.en] : [text.en, text.ar];
  return first.trim() === '' ? second : first;
}

/** The first filled text, the store's language before the other, and for each language what the merchant wrote for search engines before the plain text. */
function choose(locale: Locale, seo: LocalizedText | undefined, plain: LocalizedText): string {
  const order = locale === 'ar' ? [seo?.ar, plain.ar, seo?.en, plain.en] : [seo?.en, plain.en, seo?.ar, plain.ar];
  return order.find((text) => text !== undefined && text.trim() !== '') ?? '';
}

/** A weak validator: the version and the exact page. Data that changed under one version changes the page, so never a stale 304. */
function weakEtag(versionId: string, html: string): string {
  const hash = createHash('sha256').update(versionId).update('\0').update(html).digest('hex').slice(0, 24);
  return `W/"${hash}"`;
}

/** A render failure as the log keeps it: what failed, not the words of a database error (they repeat the values it was given, SEC-1). */
function failureOfLog(failure: RenderFailure): Record<string, unknown> {
  if (failure.kind === 'data') return { kind: 'data', transient: failure.transient === true };
  return { ...failure };
}

/**
 * Which engine page a failed render is shown as. A render that ran out of time, and one whose
 * database was busy or gone, may succeed a moment later: 503 and a Retry-After. Anything else is ours: 500.
 */
export function failureKind(failure: RenderFailure): EnginePageKind {
  const passing = failure.kind === 'timeout' || (failure.kind === 'data' && failure.transient === true);
  return passing ? 'unavailable' : 'error';
}

/**
 * The language of a page: `?lang=` when the store has enabled it, the store's primary language otherwise
 * (a language the store did not enable is not an error, it is ignored). `primary` is where a bad value falls back to.
 */
export function localeOf(search: string, shop: HeadFacts['shop']): Locale {
  const asked = languageChoice(new URLSearchParams(search).get('lang') ?? undefined);
  return asked !== undefined && shop.locales.includes(asked) ? asked : shop.primaryLocale;
}

/** The text of a store policy, in the language it is drawn in. */
interface PolicyText {
  readonly locale: Locale;
  readonly title: string;
  readonly body: string;
}

interface Plan {
  readonly template: string;
  readonly handle: string | undefined;
  readonly locale: Locale;
  readonly head: string;
  readonly noindex: boolean;
}

function hasTemplate(files: ThemeSource, name: string): boolean {
  return Object.hasOwn(files, `templates/${name}.json`);
}

/** The template, the handle and the head for what the path asked, given what the store has. */
function plan(
  target: Target,
  deps: StorefrontDeps,
  route: ReturnType<typeof matchRoute>,
  facts: HeadFacts,
  files: ThemeSource,
  locale: Locale,
  policy: PolicyText | undefined,
): Plan {
  let template = route.template;
  let handle = route.handle;
  let subject: HeadSubject | undefined;

  if (route.policy !== undefined) {
    // A policy of the store: the theme's page template with the policy's text, or a page that is not there.
    if (policy === undefined) {
      template = '404';
      handle = undefined;
    } else {
      subject = { title: policy.title, description: '', imageSrc: undefined, kind: 'website' };
    }
  } else if (route.subject !== undefined && facts.subject.status === 'found') {
    const found = facts.subject;
    subject = {
      title: choose(locale, found.seo?.title, found.title),
      description: choose(locale, found.seo?.description, found.description),
      imageSrc: found.imageSrc,
      price: route.subject === 'product' ? found.price : undefined,
      kind: route.subject === 'product' ? 'product' : 'website',
    };
    if (route.subject === 'page' && found.template !== undefined && hasTemplate(files, found.template)) template = found.template;
  } else if (route.subject !== undefined) {
    template = '404';
    handle = undefined;
  }
  // A page the theme has no template for (a list of collections, say) is a page that is not there.
  if (template !== '404' && !hasTemplate(files, template)) {
    template = '404';
    handle = undefined;
  }

  const noindex = target.preview || target.pendingReview || template === '404';
  const head = buildContentForHeader({
    urls: deps.urls,
    subdomain: target.subdomain,
    locale,
    primaryLocale: facts.shop.primaryLocale,
    locales: facts.shop.locales,
    shopName: pick(locale, facts.shop.name),
    path: template === '404' ? '/' : route.path,
    subject: template === '404' ? undefined : subject,
    noindex,
  });
  return { template, handle, locale, head, noindex };
}

/** The request's cart, read when it carries a cart cookie and the store has a cart to read. */
async function cartOf(deps: StorefrontDeps, target: Target, request: PageRequest, locale: Locale): Promise<CartSnapshot | undefined> {
  if (deps.cart === undefined || request.cartToken === undefined) return undefined;
  return deps.cart.read({ subdomain: target.subdomain, token: request.cartToken, locale });
}

/**
 * A page that is one shopper's: the cart page itself, and any page rendered for a cart with something in it
 * (a line, or the notice of a line that was taken out). It is never kept in the shared cache nor served from it.
 */
function isPersonal(route: ReturnType<typeof matchRoute>, cart: CartSnapshot | undefined): boolean {
  return route.template === 'cart' || (cart !== undefined && (cart.items.length > 0 || cart.notices.length > 0));
}

/** A preview page carries the bridge as a file to load; a store page never does (UI-8). */
function withBridge(html: string, versionId: string): string {
  const at = html.lastIndexOf('</body>');
  const tag = bridgeTag(versionId);
  return at === -1 ? html + tag : html.slice(0, at) + tag + html.slice(at);
}

/** The kind of page a template is, for the visit beacon; a 404 and a template that is none of them have none. */
const BEACON_PAGES: ReadonlyMap<string, string> = new Map([['index', 'home'], ['collection', 'collection'], ['product', 'product'], ['cart', 'cart'], ['search', 'search'], ['page', 'page'], ['list-collections', 'page']]);

/** The page with the platform's visit tag at the end of its body (spec 18.11): added after the render, so no theme can leave it out. */
function withBeacon(html: string, deps: StorefrontDeps, chosen: Plan, route: ReturnType<typeof matchRoute>, facts: HeadFacts): string {
  const page = route.policy !== undefined && chosen.template !== '404' ? 'page' : BEACON_PAGES.get(chosen.template.split('.')[0] ?? '');
  if (deps.beacon === undefined || page === undefined) return html;
  const id = chosen.template !== '404' && route.subject !== undefined && facts.subject.status === 'found' ? facts.subject.id : undefined;
  const tag = deps.beacon({ page, id });
  const at = html.lastIndexOf('</body>');
  return at === -1 ? html + tag : html.slice(0, at) + tag + html.slice(at);
}

/** The page with the store's pixel tag at the end of its head, and the policy that lets the providers load. */
async function withPixels(html: string, deps: StorefrontDeps, target: Target, chosen: Plan, route: ReturnType<typeof matchRoute>, facts: HeadFacts): Promise<{ readonly html: string; readonly policy: string | undefined }> {
  if (deps.pixels === undefined || target.preview || target.pendingReview) return { html, policy: undefined };
  const subject = chosen.template !== '404' && route.subject === 'product' && facts.subject.status === 'found' ? facts.subject : undefined;
  const added = await deps.pixels(target.storeId, {
    page: (route.policy !== undefined && chosen.template !== '404' ? 'page' : BEACON_PAGES.get(chosen.template.split('.')[0] ?? '')) ?? 'other',
    language: chosen.locale === 'en' ? 'en' : 'ar',
    subdomain: target.subdomain,
    ...(subject?.id === undefined ? {} : { product: { id: subject.id, amount: subject.price?.amount, currency: subject.price?.currency } }),
  });
  if (added === undefined) return { html, policy: undefined };
  const at = html.indexOf('</head>');
  return { html: at === -1 ? `${added.tag}${html}` : `${html.slice(0, at)}${added.tag}${html.slice(at)}`, policy: added.policy };
}

/** A page the cache answered: it costs the store nothing against its cap (spec 16) and is counted as a hit. */
function fromCache(deps: StorefrontDeps, target: Target, page: PageResponse): PageResponse {
  deps.onPageCache?.('hit');
  deps.admission?.leave(target.subdomain);
  return page;
}

async function renderPage(deps: StorefrontDeps, hot: HotPath | undefined, target: Target, request: PageRequest, shed: () => PageResponse | undefined): Promise<PageResponse> {
  const route = matchRoute(request.path, request.search);
  // Kept for everyone: not a preview, not one shopper's (a cart cookie, the cart page), not a search (asked about something new nearly every time), not a policy.
  const shareable = deps.cache !== undefined && !target.preview && request.cartToken === undefined && route.template !== 'cart' && route.template !== 'search' && route.policy === undefined;
  const keyAt = (revision: number): string =>
    pageCacheKey({
      storeId: target.storeId,
      revision,
      subdomain: target.subdomain,
      language: languageChoice(new URLSearchParams(request.search).get('lang') ?? undefined),
      pendingReview: target.pendingReview,
      path: route.path,
      query: route.query,
    });
  // The revision the memory holds names the page already, so a kept page is answered before the database is touched (spec 18.1).
  if (shareable && hot !== undefined) {
    const kept = deps.cache?.get(keyAt(await hot.revision(target.storeId)));
    if (kept !== undefined) return fromCache(deps, target, kept);
  }
  // One snapshot answers the head's facts and, for a store address, which version is published:
  // two short transactions per page would cost a connection round trip each, for nothing.
  const facts = await deps.head.load(
    target.storeId,
    route.subject === undefined || route.handle === undefined ? undefined : { kind: route.subject, handle: route.handle },
    { publishedVersion: target.previewVersionId === undefined && !target.liveOnly, suggestions: target.preview },
  );
  const late = shed();
  if (late !== undefined) return late;
  // A paused store shows visitors one page for every address, before any theme is read and before anything is kept (the owner's own preview address still shows the work).
  if (facts?.shop.paused === true && !target.preview) {
    const said = localeOf(request.search, facts.shop);
    return pausedResponse(pick(said, facts.shop.name), said);
  }
  const versionId = target.previewVersionId ?? facts?.publishedVersionId;
  // No profile, or no published theme yet (and no running build to show): there is nothing to show.
  if (facts === undefined || (versionId === undefined && target.live === undefined)) return engineResponse('not_found', target.preview);
  // An old product address goes to the new one, before any file of the theme is read (CAT-7).
  if (route.subject === 'product' && facts.subject.status === 'moved') return redirectResponse(target, `/products/${encodeURIComponent(facts.subject.handle)}`);
  const asked = localeOf(request.search, facts.shop);
  // A policy is drawn in the language it has text in, which is the one asked for unless it has none in it.
  const policy = route.policy === undefined || deps.policies === undefined ? undefined : await deps.policies.read(target.storeId, route.policy, asked);
  const locale = policy?.locale ?? asked;
  const cart = await cartOf(deps, target, request, locale);
  const personal = isPersonal(route, cart);
  // What the facts say the revision is moves the memory forward, so the next request asks for the page under it.
  if (shareable) hot?.observe(target.storeId, facts.revision);
  // A page already rendered for this very request, under this very revision, is the page (spec 11.6).
  const key = shareable && versionId !== undefined ? keyAt(facts.revision) : undefined;
  const kept = key === undefined ? undefined : deps.cache?.get(key);
  if (kept !== undefined) return fromCache(deps, target, kept);
  if (key !== undefined) deps.onPageCache?.('miss');
  const produce = async (): Promise<PageResponse> => {
    // What a running job has pulled comes first (spec 11.8): the newest snapshot, then the newest that rendered, then the draft.
    // A snapshot that cannot be drawn never replaces the one that could; only a failure that is not the snapshot's own (a slow render, a busy database) ends the request.
    const draw = async (id: string, files: ThemeSource, building: boolean): Promise<PageResponse | { readonly failed: RenderFailure; readonly ms: number; readonly template: string }> => {
      const chosen = plan(target, deps, route, facts, files, locale, policy);
      const result = await deps.renderer.render({
        themeVersionId: id,
        files,
        template: chosen.template,
        locale: chosen.locale,
        path: route.path,
        query: route.query,
        handle: chosen.handle,
        // Only a preview address reads what the AI suggested (spec 11.4.1); the flag is the host's, never the request's.
        data: { kind: 'store', storeId: target.storeId, mediaOrigin: mediaOrigin(deps.urls), ...(target.preview ? { suggestions: true } : {}) },
        head: chosen.head,
        ...(cart === undefined ? {} : { cart }),
        ...(policy === undefined || chosen.template === '404' || route.policy === undefined ? {} : { policyPage: { title: policy.title, body: policy.body, url: route.path } }),
      });
      if (!result.ok) return { failed: result.failure, ms: result.ms, template: chosen.template };
      const rendered = carryLanguage({ html: result.html, locale, primary: facts.shop.primaryLocale, multilingual: facts.shop.locales.length > 1 });
      // Only real visits of a store that is open: never a preview, never a store awaiting approval (spec 18.11).
      const counted = target.preview || target.pendingReview ? rendered : withBeacon(rendered, deps, chosen, route, facts);
      const pixeled = await withPixels(counted, deps, target, chosen, route, facts);
      const carried = pixeled.html;
      return {
        kind: 'page',
        status: chosen.template === '404' ? 404 : 200,
        html: target.preview ? withBridge(withPreviewBar(carried, previewBarHtml({ urls: deps.urls, storeId: target.storeId, locale, building })), id) : carried,
        cache: target.preview ? 'none' : personal ? 'private' : 'revalidate',
        preview: target.preview,
        noindex: chosen.noindex,
        etag: target.preview || personal ? undefined : weakEtag(id, carried),
        retryAfterSeconds: undefined,
        location: undefined,
        ...(pixeled.policy === undefined ? {} : { policy: pixeled.policy }),
        engine: undefined,
      };
    };

    for (const snapshot of liveCandidates(target.live)) {
      const drawn = await draw(snapshot.id, snapshot.files, true);
      if ('kind' in drawn) {
        await deps.live?.markRendered(target.storeId, snapshot.id);
        return drawn;
      }
      if (failureKind(drawn.failed) === 'unavailable') return engineResponse('unavailable', true, RETRY_AFTER_SECONDS);
    }
    // A first build has no draft to fall back to: the page is not there yet, and the next snapshot may be.
    if (versionId === undefined) return engineResponse('unavailable', true, RETRY_AFTER_SECONDS);

    const files = await deps.themes.files(target.storeId, versionId);
    // The version is gone (a preview of a deleted draft).
    if (files === undefined) return engineResponse('not_found', target.preview);

    const drawn = await draw(versionId, files, false);
    if (!('kind' in drawn)) {
      const kind = failureKind(drawn.failed);
      deps.log.error('storefront.render_failed', {
        storeId: target.storeId,
        versionId,
        template: drawn.template,
        path: route.path,
        failure: failureOfLog(drawn.failed),
        // Why the visitor got a 503 or a 500, in one word for whoever reads the log.
        reason: kind === 'unavailable' ? (drawn.failed.kind === 'timeout' ? 'render_timeout' : 'data_unavailable') : 'render_error',
        ms: drawn.ms,
      });
      return engineResponse(kind, target.preview, kind === 'unavailable' ? RETRY_AFTER_SECONDS : undefined);
    }
    // Only a page that is there is kept: a crawler asking for a thousand paths that are not would push every real page out.
    if (key !== undefined && drawn.status === 200) deps.cache?.set(key, drawn);
    return drawn;
  };
  // Requests that want the same page at the same moment share one render.
  return key === undefined || hot === undefined ? produce() : hot.render(key, produce);
}

/** The snapshots of a running job to try, best first: the newest, then the newest that rendered. */
function liveCandidates(live: LiveEntry | undefined): readonly LiveSnapshot[] {
  if (live === undefined) return [];
  return live.lastGood === undefined || live.lastGood.id === live.current.id ? [live.current] : [live.current, live.lastGood];
}

/** The store address a request is for, when it is one the cap counts. */
function capped(deps: StorefrontDeps, hostHeader: string | undefined): { readonly subdomain: string; readonly preview: boolean } | undefined {
  if (deps.admission === undefined) return undefined;
  const host = classifyHost(normalizeHostHeader(hostHeader), deps.urls);
  return host.kind === 'store' || host.kind === 'preview' ? { subdomain: host.subdomain, preview: host.kind === 'preview' } : undefined;
}

export async function servePage(deps: StorefrontDeps, hot: HotPath | undefined, request: PageRequest): Promise<PageResponse> {
  const started = performance.now();
  // A store over its cap is refused before anything is read for it (spec 16): the refusal costs no database.
  const counted = capped(deps, request.host);
  const wait = counted === undefined ? undefined : deps.admission?.enter(counted.subdomain);
  if (wait !== undefined) return engineResponse('unavailable', counted?.preview === true, wait);
  const resolved = await resolveTarget(deps, request.host, request.serviceWorkerFetch);
  if (!resolved.ok) return resolved.response;
  const { target } = resolved;
  // A request that waited longer than a render may take for the database and the pool is answered 503 now,
  // not rendered late: under overload every extra step only deepens the queue behind it.
  const budgetMs = deps.waitBudgetMs ?? LIMITS.renderTimeoutMs;
  const shed = (): PageResponse | undefined => {
    const waited = performance.now() - started;
    if (waited <= budgetMs) return undefined;
    deps.log.error('storefront.shed', { storeId: target.storeId, reason: 'queue_timeout', waitedMs: Math.round(waited) });
    return engineResponse('unavailable', target.preview, RETRY_AFTER_SECONDS);
  };
  try {
    return shed() ?? (await renderPage(deps, hot, target, request, shed));
  } catch (error) {
    // What kind of error, never its words: a database error repeats the values of the statement (SEC-1).
    deps.log.error('storefront.failed', { storeId: target.storeId, error: error instanceof Error ? error.name : typeof error });
    const unavailable = isAppError(error) && error.kind === 'unavailable';
    return engineResponse(unavailable ? 'unavailable' : 'error', target.preview, unavailable ? RETRY_AFTER_SECONDS : undefined);
  }
}
