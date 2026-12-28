// CMP-8 (spec 18.15): the campaigns screen in real Chromium, in Arabic and English: a new campaign written and saved,
// its preview, the test send, the send after asking, the numbers, pause and resume.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { json, recordOf } from './m23-kit.ts';
import { ar, en, startMarketingRig, type MarketingRig } from './m27b-kit.ts';

interface Saved {
  readonly name: string;
  readonly segmentId: string | null;
  readonly content: Record<string, unknown>;
}

const world = { campaign: undefined as (Saved & { id: string; status: string; scheduledAt: null; createdAt: string }) | undefined };
const RESULTS = { recipients: 3, sent: 2, failed: 1, unsubscribed: 1, clicks: 4, orders: 1, revenueMinor: '12500', currency: 'SAR' };
const saved = (body: unknown): Saved => {
  const record = recordOf(body);
  return { name: String(record['name']), segmentId: null, content: recordOf(record['content']) };
};

let m: MarketingRig;
let storeId = '';

beforeAll(async () => {
  m = await startMarketingRig(async (call, route) => {
    const { method, path } = call;
    const campaign = world.campaign;
    const reply = async (status: number, body?: unknown): Promise<boolean> => {
      await json(route, status, body);
      return true;
    };
    if (path === '/sales/segments') return reply(200, []);
    if (path === '/marketing/campaigns' && method === 'GET') return reply(200, { items: campaign === undefined ? [] : [campaign] });
    if (path === '/marketing/campaigns' && method === 'POST') {
      world.campaign = { ...saved(call.body), id: 'c1', status: 'draft', scheduledAt: null, createdAt: '2030-01-05T10:00:00.000Z' };
      return reply(201, { id: 'c1' });
    }
    if (campaign === undefined) return false;
    if (path === '/marketing/campaigns/c1' && method === 'GET') return reply(200, { campaign, results: RESULTS, audience: 3 });
    if (path === '/marketing/campaigns/c1/preview') return reply(200, { subject: 'عرض نهاية الأسبوع', text: 'خصم على القهوة' });
    if (path === '/marketing/campaigns/c1/test') return reply(200, { to: 'owner@example.com' });
    const next = path.endsWith('/send') || path.endsWith('/resume') ? 'sending' : path.endsWith('/pause') ? 'paused' : undefined;
    if (next === undefined) return false;
    world.campaign = { ...campaign, status: next };
    return reply(204);
  });
});
afterAll(async () => {
  await m.close();
});

describe('CMP-8: e-mail campaigns in the panel', () => {
  it('is in the navigation and writes a new campaign, in Arabic', async () => {
    storeId = await signUpWithStore(m.page, m.rig, 'campaigns@example.com', 'متجر الحملات');
    await openPanelAt(m.page, m.rig, storeId, 'campaigns');
    const nav = m.page.getByRole('navigation', { name: ar('nav.label') });
    expect(await nav.getByRole('link', { name: ar('nav.campaigns'), exact: true }).getAttribute('href')).toBe(`#/stores/${storeId}/campaigns`);
    await m.page.getByText(ar('campaigns.empty')).waitFor();
    await m.page.getByRole('button', { name: ar('campaigns.new') }).click();
    const form = m.page.getByRole('region', { name: ar('campaigns.new') });
    await form.getByLabel(ar('campaigns.name')).fill('نهاية الأسبوع');
    await form.getByLabel(ar('campaigns.subject')).fill('عرض نهاية الأسبوع');
    await form.getByRole('button', { name: ar('campaigns.block.add') }).click();
    await form.getByRole('textbox', { name: ar('campaigns.block.text') }).fill('خصم على القهوة');
    await expectNoSidewaysScroll(m.page);
    await form.getByRole('button', { name: ar('campaigns.save') }).click();
    await m.page.getByText(ar('campaigns.saved')).waitFor();
    expect(m.last('POST', '/marketing/campaigns')?.body).toEqual({ name: 'نهاية الأسبوع', segmentId: null, content: { ar: { subject: 'عرض نهاية الأسبوع', blocks: [{ type: 'text', text: 'خصم على القهوة' }] } } });
  });

  it('previews, sends a test, and sends only after asking', async () => {
    const panel = m.page.getByRole('region', { name: 'نهاية الأسبوع' });
    await panel.getByRole('button', { name: ar('campaigns.preview.ar') }).click();
    await panel.getByRole('heading', { name: 'عرض نهاية الأسبوع' }).waitFor();
    await panel.getByRole('button', { name: ar('campaigns.test') }).click();
    await m.page.getByText(ar('campaigns.tested', { to: 'owner@example.com' })).waitFor();
    await panel.getByRole('button', { name: ar('campaigns.send'), exact: true }).click();
    expect(m.last('POST', '/marketing/campaigns/c1/send')).toBeUndefined();
    await m.page.getByRole('alertdialog').getByRole('button', { name: ar('campaigns.send'), exact: true }).click();
    await panel.getByText(ar('campaigns.status.sending'), { exact: true }).waitFor();
    expect(m.last('POST', '/marketing/campaigns/c1/send')?.body).toEqual({});
  });

  it('shows the numbers, pauses and resumes', async () => {
    const panel = m.page.getByRole('region', { name: 'نهاية الأسبوع' });
    const text = await panel.innerText();
    for (const key of ['recipients', 'sent', 'failed', 'unsubscribed', 'clicks', 'orders', 'revenue'] as const) expect(text).toContain(ar(`campaigns.result.${key}`));
    await panel.getByRole('button', { name: ar('campaigns.pause') }).click();
    await panel.getByRole('button', { name: ar('campaigns.resume') }).click();
    await panel.getByRole('button', { name: ar('campaigns.pause') }).waitFor();
    await expectNoSidewaysScroll(m.page);
  });

  it('reads in English with no Arabic of its own', async () => {
    await openPanelAt(m.page, m.rig, storeId, 'campaigns', 'en');
    await m.page.getByRole('button', { name: en('campaigns.open') }).click();
    await m.page.getByRole('region', { name: 'نهاية الأسبوع' }).getByText(en('campaigns.result.revenue')).waitFor();
    expect(await arabicOfItsOwn(m.page, /متجر الحملات|نهاية الأسبوع/gu)).toBeNull();
    await expectNoSidewaysScroll(m.page);
    expect(m.problems).toEqual([]);
  });
});
