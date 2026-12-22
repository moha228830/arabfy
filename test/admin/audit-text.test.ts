// Item 13 (spec 13.5): the audit log in plain words. Each action type has a sentence in a catalogue, in both
// languages, naming the store and who did it; the technical route stays in the details row and never in the sentence.
import { describe, expect, it } from 'vitest';
import { auditSentence, AUDIT_ACTIONS } from '../../apps/admin/src/audit-text.ts';
import { STRINGS } from '../../apps/admin/src/strings.ts';

const line = (action: string, actorKind: string | undefined = 'platform_admin', details: Record<string, unknown> = {}) => ({ action, actorKind, details });
const text = (lang: 'ar' | 'en', l: ReturnType<typeof line>, store: string | undefined = 'متجر العطور') => {
  const s = auditSentence(lang, l, store);
  return { ...s, text: s.before + (s.linked ? store : '') + s.after };
};

describe('the sentence of an action', () => {
  it('says what the admin did to which store, in Arabic and in English', () => {
    const ar = text('ar', line('store.approved'));
    expect(ar.text).toBe('وافق المدير على المتجر متجر العطور');
    expect(ar.linked).toBe(true);
    expect(text('en', line('store.approved'), 'Perfumes').text).toBe('An admin approved the store Perfumes');
    expect(text('ar', line('store.suspended')).text).toContain('أوقف');
    expect(text('ar', line('store.unsuspended')).text).toContain('أعاد');
  });

  it('names who acted when the action can be anyone\'s', () => {
    expect(text('ar', line('store.renamed', 'owner')).text).toContain('مالك المتجر');
    expect(text('ar', line('store.renamed', 'platform_admin')).text).toContain('فريق المنصة');
    expect(text('en', line('member.invited', 'owner'), 'Shop').text).toMatch(/Store owner/u);
  });

  it('says the plan change with the names of both plans', () => {
    const s = text('ar', line('plan.changed', 'platform_admin', { from: 'starter', to: 'growth', reason: 'سبب' }));
    expect(s.text).toContain('الأساسية');
    expect(s.text).toContain('النمو');
    expect(text('en', line('plan.changed', 'platform_admin', { from: 'growth', to: 'scale' }), 'Shop').text).toContain('Growth');
  });

  it('names a change to the design in words, never the route\'s own name', () => {
    for (const action of ['PUT /v1/stores/:storeId/theme-editor/draft', 'POST /v1/stores/:storeId/theme-editor/publish', 'POST /v1/stores/:storeId/themes/x/restore']) {
      const ar = text('ar', line(action, 'owner')).text;
      expect(ar, action).toContain('التصميم');
      expect(ar, action).not.toMatch(/theme|[()]/u);
      expect(text('en', line(action, 'owner'), 'Shop').text, action).toContain('the design');
    }
  });

  it('reads the entry into a store and its end', () => {
    expect(text('ar', line('admin.entry.started')).text).toContain('دخل');
    expect(text('ar', line('admin.entry.ended')).text).toContain('انتهى');
  });

  it('reads a merchant\'s route lines by what they touch: a verb and a noun, never the path', () => {
    expect(text('ar', line('POST /v1/stores/:storeId/products', 'owner')).text).toContain('منتج');
    expect(text('en', line('DELETE /v1/stores/:storeId/coupons/:couponId', 'staff'), 'Shop').text).toMatch(/deleted a coupon/u);
    expect(text('en', line('PUT /v1/stores/:storeId/settings', 'owner'), 'Shop').text).toMatch(/changed the settings/u);
  });

  it('reads an admin route line, which names no store, without a store name', () => {
    const s = text('ar', line('PUT /v1/admin/cap'), undefined);
    expect(s.linked).toBe(false);
    expect(s.text).toContain('الحد اليومي');
    expect(text('en', line('POST /v1/admin/allowlist'), undefined).text).toMatch(/sign-up list/u);
  });

  it('falls back to a general sentence for an action nobody catalogued, and still shows no route', () => {
    for (const lang of ['ar', 'en'] as const) {
      const s = text(lang, line('PATCH /v1/stores/:storeId/gizmos/:id', 'owner'));
      expect(s.text, lang).not.toMatch(/\/v1|:storeId|PATCH/u);
      expect(s.text.length, lang).toBeGreaterThan(8);
    }
    expect(text('en', line('something.odd', undefined), undefined).text).not.toContain('something.odd');
  });

  it('says the action and its target even for a line nobody catalogued (never the bare path, never just "did something")', () => {
    const unknownStoreRoute = { ar: text('ar', line('PATCH /v1/stores/:storeId/gizmos/:id', 'owner')).text, en: text('en', line('PATCH /v1/stores/:storeId/gizmos/:id', 'owner'), 'Shop').text };
    expect(unknownStoreRoute.ar).toContain('عدّل');
    expect(unknownStoreRoute.ar).toContain('gizmos');
    expect(unknownStoreRoute.en).toMatch(/changed .*gizmos/u);
    const page = { ar: text('ar', line('POST /api/projects', undefined), undefined).text, en: text('en', line('DELETE /api/projects/:id/attachments', undefined), undefined).text };
    expect(page.ar).toContain('أضاف');
    expect(page.ar).toContain('projects');
    expect(page.ar).not.toContain('/api');
    expect(page.en).toMatch(/deleted .*projects attachments/u);
    expect(page.en).not.toMatch(/\/api|:id/u);
    // The lines the program itself writes are catalogued, so Arabic never carries a path word.
    for (const action of ['POST /v1/invites/preview', 'POST /v1/invites/accept', 'DELETE /v1/impersonation']) expect(text('ar', line(action, undefined), undefined).text, action).not.toMatch(/[A-Za-z]/u);
    // A line with nothing to read keeps the general sentence.
    expect(text('en', line('something.odd', undefined), undefined).text).toBe('Platform team did something');
  });

  it('has a sentence in both languages for every action it lists, and the list is what the filter offers', () => {
    expect(AUDIT_ACTIONS.length).toBeGreaterThan(10);
    for (const action of AUDIT_ACTIONS) {
      for (const lang of ['ar', 'en'] as const) expect(text(lang, line(action)).text.length, `${action} ${lang}`).toBeGreaterThan(8);
    }
    expect(Object.keys(STRINGS).some((key) => key.startsWith('audit.s.'))).toBe(true);
  });
});
