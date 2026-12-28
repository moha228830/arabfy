// Shared by the m27 marketing screen tests (spec 18.15): a browser on the real panel whose marketing calls are
// answered by the test, which records every one.
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { json, type Call } from './m23-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

export const ar = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('ar', key, gaps);
export const en = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('en', key, gaps);

export type Answer = (call: Call, route: Route) => Promise<boolean> | boolean;

export interface MarketingRig {
  readonly rig: PanelRig;
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly calls: Call[];
  readonly problems: string[];
  last(method: string, path: string): Call | undefined;
  close(): Promise<void>;
}

/** `answer` gets the path without the store prefix, for the marketing calls and the segments the campaigns use. */
export async function startMarketingRig(answer: Answer): Promise<MarketingRig> {
  const rig = await startPanelRig();
  const browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const problems: string[] = [];
  const calls: Call[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (/Failed to load resource/u.test(message.text())) return;
    if (message.type() === 'error' || /Content Security Policy|Refused to/iu.test(message.text())) problems.push(`console ${message.type()}: ${message.text()}`);
  });
  await context.route(/\/v1\/stores\/[^/]+\/(marketing|sales\/segments)(\/|\?|$)/u, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const raw = request.postData();
    const call: Call = { method: request.method(), path: url.pathname.replace(/^\/v1\/stores\/[^/]+/u, ''), query: url.search, body: raw === null ? undefined : (JSON.parse(raw) as unknown) };
    calls.push(call);
    if (await answer(call, route)) return;
    await json(route, 404, { code: 'not_found', message: call.path });
  });
  return {
    rig,
    browser,
    context,
    page,
    calls,
    problems,
    last: (method, path) => calls.findLast((c) => c.method === method && c.path === path),
    async close() {
      await browser.close();
      await rig.close();
    },
  };
}
