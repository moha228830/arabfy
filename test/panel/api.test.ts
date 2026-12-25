// What each call of the typed client puts on the wire: the path, the method, the body. These are
// the panel's whole contract with /v1 (docs/design/permissions.md lists the routes).
import { describe, expect, it } from 'vitest';
import { createApi } from '../../apps/panel/src/api/api.ts';
import { createHttp } from '../../apps/panel/src/api/http.ts';
import { fetchDouble } from './fetch-double.ts';

const S = '0193b1de-aaaa-7bbb-8ccc-0123456789ab';
const V = '0193b1de-bbbb-7bbb-8ccc-0123456789ab';

const PRODUCT = {
  id: 'p1',
  handle: 'tee',
  status: 'draft',
  titleAr: 'تيشيرت',
  titleEn: 'Tee',
  descriptionAr: '',
  descriptionEn: '',
  seoTitleAr: '',
  seoTitleEn: '',
  seoDescriptionAr: '',
  seoDescriptionEn: '',
  options: [],
  variants: [],
  images: [],
  currency: 'SAR',
  version: 1,
  createdAt: '2030-01-01T00:00:00.000Z',
  updatedAt: '2030-01-01T00:00:00.000Z',
};

function setup() {
  const double = fetchDouble();
  const api = createApi(createHttp({ fetch: double.fetch, token: () => 'tok', language: () => 'ar' }));
  return { double, api };
}

describe('catalog calls', () => {
  it('lists products with a status and a page', async () => {
    const { double, api } = setup();
    double.answer(200, { items: [{ id: 'p1', handle: 'tee', status: 'active', titleAr: 'ت', titleEn: '', variantCount: 1, version: 1, createdAt: '2030-01-01T00:00:00.000Z' }], total: 41, limit: 20, next: 'c2' });
    const page = await api.products.list(S, { status: 'active', limit: 20, after: 'c1' });
    expect(double.sent[0]).toMatchObject({ method: 'GET', url: `/v1/stores/${S}/catalog/products?status=active&limit=20&after=c1` });
    expect(page).toMatchObject({ total: 41, limit: 20, next: 'c2' });
    expect(page.items).toHaveLength(1);
  });

  it('creates, updates, publishes and archives a product', async () => {
    const { double, api } = setup();
    for (let i = 0; i < 4; i += 1) double.answer(200, PRODUCT);
    await api.products.create(S, { titleAr: 'تيشيرت', handle: 'tee' });
    await api.products.update('s', 'p1', { titleEn: 'Tee' });
    await api.products.publish('s', 'p1');
    await api.products.archive('s', 'p1');
    expect(double.sent.map((r) => `${r.method} ${r.url}`)).toEqual([
      `POST /v1/stores/${S}/catalog/products`,
      'PATCH /v1/stores/s/catalog/products/p1',
      'POST /v1/stores/s/catalog/products/p1/publish',
      'POST /v1/stores/s/catalog/products/p1/archive',
    ]);
    expect(double.sent[0]?.body).toEqual({ titleAr: 'تيشيرت', handle: 'tee' });
  });

  it('sets options, generates variants with a price string, and edits one variant', async () => {
    const { double, api } = setup();
    for (let i = 0; i < 4; i += 1) double.answer(200, PRODUCT);
    await api.products.setOptions('s', 'p1', [{ nameAr: 'المقاس', nameEn: 'Size', valuesAr: ['ص', 'و'], valuesEn: ['S', 'M'] }]);
    await api.products.generateVariants('s', 'p1', { priceMinor: '14999' });
    await api.products.updateVariant('s', 'p1', 'v1', { priceMinor: '15000', sku: null });
    await api.products.changeHandle('s', 'p1', 'tee-2');
    expect(double.sent.map((r) => `${r.method} ${r.url}`)).toEqual([
      'PUT /v1/stores/s/catalog/products/p1/options',
      'POST /v1/stores/s/catalog/products/p1/variants/generate',
      'PATCH /v1/stores/s/catalog/products/p1/variants/v1',
      'PUT /v1/stores/s/catalog/products/p1/handle',
    ]);
    expect(double.sent[0]?.body).toEqual({ options: [{ nameAr: 'المقاس', nameEn: 'Size', valuesAr: ['ص', 'و'], valuesEn: ['S', 'M'] }] });
    expect(double.sent[1]?.body).toEqual({ priceMinor: '14999' });
    expect(double.sent[3]?.body).toEqual({ handle: 'tee-2' });
  });

  it('attaches a picture by its media id, edits its alt text, puts the pictures in order and takes one off', async () => {
    const { double, api } = setup();
    const image = { id: 'i1', mediaId: 'm1', position: 0, src: 'http://media.stores.localhost/s/m1.png', altAr: 'ا', altEn: 'a', width: 2, height: 3 };
    for (let i = 0; i < 4; i += 1) double.answer(i === 0 ? 201 : 200, { ...PRODUCT, images: [image] });
    const product = await api.products.attachImage(S, 'p1', { mediaId: 'm1', altEn: 'a' });
    await api.products.updateImage(S, 'p1', 'i1', { altAr: 'ا' });
    await api.products.reorderImages(S, 'p1', ['i1']);
    await api.products.detachImage(S, 'p1', 'i1');
    expect(product.images[0]).toMatchObject({ id: 'i1', mediaId: 'm1', altAr: 'ا', width: 2 });
    expect(double.sent.map((r) => `${r.method} ${r.url.replace(S, ':s')}`)).toEqual([
      'POST /v1/stores/:s/catalog/products/p1/images',
      'PATCH /v1/stores/:s/catalog/products/p1/images/i1',
      'PUT /v1/stores/:s/catalog/products/p1/images/order',
      'DELETE /v1/stores/:s/catalog/products/p1/images/i1',
    ]);
    expect(double.sent[0]?.body).toEqual({ mediaId: 'm1', altEn: 'a' });
    expect(double.sent[1]?.body).toEqual({ altAr: 'ا' });
    expect(double.sent[2]?.body).toEqual({ imageIds: ['i1'] });
  });

  it('encodes an id in the path so it cannot change the route', async () => {
    const { double, api } = setup();
    double.answer(200, PRODUCT);
    await api.products.get('s', '../x?y#z');
    expect(double.sent[0]?.url).toBe(`/v1/stores/s/catalog/products/${encodeURIComponent('../x?y#z')}`);
  });

  it('searches products', async () => {
    const { double, api } = setup();
    double.answer(200, [{ id: 'p', handle: 'h', status: 'active', titleAr: 'ا', titleEn: '' }]);
    const hits = await api.products.search(S, 'تيش');
    expect(hits).toHaveLength(1);
    expect(double.sent[0]?.url).toBe(`/v1/stores/${S}/catalog/search?q=${encodeURIComponent('تيش')}`);
  });

  it('works with collections', async () => {
    const { double, api } = setup();
    const collection = { id: 'c1', handle: 'new', status: 'draft', titleAr: 'جديد', titleEn: '', descriptionAr: '', descriptionEn: '', productIds: [] };
    for (let i = 0; i < 4; i += 1) double.answer(200, i === 0 ? [collection] : collection);
    await api.collections.list(S);
    await api.collections.create(S, { titleAr: 'جديد' });
    await api.collections.update(S, 'c1', { status: 'active' });
    await api.collections.setProducts(S, 'c1', ['p1', 'p2']);
    expect(double.sent.map((r) => `${r.method} ${r.url.replace(S, ':s')}`)).toEqual([
      'GET /v1/stores/:s/catalog/collections',
      'POST /v1/stores/:s/catalog/collections',
      'PATCH /v1/stores/:s/catalog/collections/c1',
      'PUT /v1/stores/:s/catalog/collections/c1/products',
    ]);
    expect(double.sent[3]?.body).toEqual({ productIds: ['p1', 'p2'] });
  });
});

describe('stock calls', () => {
  it('lists locations, reads and sets a variant stock, and untracks it', async () => {
    const { double, api } = setup();
    double.answer(200, [{ id: 'l1', name: 'main', isDefault: true }]);
    double.answer(200, { variantId: V, total: 3, levels: [{ locationId: 'l1', version: 1, available: 3, lowThreshold: 0 }] });
    double.answer(200, { variantId: V, total: 7, levels: [{ locationId: 'l1', version: 2, available: 7, lowThreshold: 2 }] });
    double.answer(200, { variantId: V, total: 9, levels: [{ locationId: 'l1', version: 3, available: 9, lowThreshold: 2 }] });
    double.answer(200, { variantId: V, total: null, levels: [] });
    await api.stock.locations(S);
    await api.stock.get(S, V);
    await api.stock.set(S, V, { locationId: 'l1', available: 7, lowThreshold: 2 });
    await api.stock.adjust(S, V, { locationId: 'l1', delta: 2, expectedVersion: 2 });
    await api.stock.untrack(S, V);
    expect(double.sent.map((r) => `${r.method} ${r.url.replace(S, ':s').replace(V, ':v')}`)).toEqual([
      'GET /v1/stores/:s/inventory/locations',
      'GET /v1/stores/:s/inventory/variants/:v',
      'PUT /v1/stores/:s/inventory/variants/:v/levels',
      'POST /v1/stores/:s/inventory/variants/:v/levels/adjust',
      'DELETE /v1/stores/:s/inventory/variants/:v/levels',
    ]);
    expect(double.sent[2]?.body).toEqual({ locationId: 'l1', available: 7, lowThreshold: 2 });
    expect(double.sent[3]?.body).toEqual({ locationId: 'l1', delta: 2, expectedVersion: 2 });
  });
});

describe('content calls', () => {
  const TYPE = { handle: 'branch', nameAr: 'فرع', nameEn: 'Branch', fields: [], entryCount: 3, createdAt: '2030-01-01T00:00:00.000Z' };

  it('defines, changes and removes a type', async () => {
    const { double, api } = setup();
    double.answer(200, [TYPE]);
    double.answer(201, TYPE);
    double.answer(200, TYPE);
    double.answer(204);
    expect((await api.content.types(S))[0]?.entryCount).toBe(3);
    await api.content.createType(S, { handle: 'branch', nameAr: 'فرع', nameEn: '', fields: [{ key: 'city', type: 'text', labelAr: 'المدينة', labelEn: '', required: true }] });
    await api.content.updateType(S, 'branch', { nameAr: 'فرع', nameEn: 'Branch', fields: [] });
    await api.content.deleteType(S, 'branch');
    expect(double.sent.map((r) => `${r.method} ${r.url.replace(S, ':s')}`)).toEqual([
      'GET /v1/stores/:s/content/types',
      'POST /v1/stores/:s/content/types',
      'PUT /v1/stores/:s/content/types/branch',
      'DELETE /v1/stores/:s/content/types/branch',
    ]);
  });

  it('reads the form the API describes for a type', async () => {
    const { double, api } = setup();
    double.answer(200, {
      handle: 'branch',
      name: { ar: 'فرع', en: 'Branch' },
      fields: [{ key: 'city', type: 'text', widget: 'text', label: { ar: 'المدينة', en: 'City' }, required: true, validation: { maxLength: 500, bilingual: true } }],
    });
    const form = await api.content.form(S, 'branch');
    expect(form.fields[0]).toMatchObject({ key: 'city', widget: 'text', required: true });
    expect(double.sent[0]?.url).toBe(`/v1/stores/${S}/content/types/branch/form`);
  });

  it('keeps entries: list with a page, create, change, remove', async () => {
    const { double, api } = setup();
    const entry = { id: 'e1', type: 'branch', status: 'draft', position: 0, values: { city: { ar: 'جدة', en: '' } }, createdAt: '2030-01-01T00:00:00.000Z', updatedAt: '2030-01-01T00:00:00.000Z' };
    double.answer(200, { items: [entry], page: 2, pageSize: 20, total: 21 });
    double.answer(201, entry);
    double.answer(200, entry);
    double.answer(204);
    const page = await api.content.entries(S, 'branch', { page: 2, pageSize: 20, status: 'draft' });
    await api.content.createEntry(S, 'branch', { values: { city: { ar: 'جدة', en: '' } }, status: 'active' });
    await api.content.updateEntry(S, 'branch', 'e1', { values: {} });
    await api.content.deleteEntry(S, 'branch', 'e1');
    expect(page.total).toBe(21);
    expect(double.sent.map((r) => `${r.method} ${r.url.replace(S, ':s')}`)).toEqual([
      'GET /v1/stores/:s/content/types/branch/entries?status=draft&page=2&pageSize=20',
      'POST /v1/stores/:s/content/types/branch/entries',
      'PUT /v1/stores/:s/content/types/branch/entries/e1',
      'DELETE /v1/stores/:s/content/types/branch/entries/e1',
    ]);
  });

  it('lists and removes form submissions', async () => {
    const { double, api } = setup();
    double.answer(200, { items: [{ id: 'f1', kind: 'contact', name: 'سارة', email: 'a@b.co', phone: '', message: 'مرحبا', mailStatus: 'sent', createdAt: '2030-01-01T00:00:00.000Z' }], page: 1, pageSize: 50, total: 1 });
    double.answer(204);
    const page = await api.content.submissions(S, { page: 1 });
    await api.content.deleteSubmission(S, 'f1');
    expect(page.items[0]?.name).toBe('سارة');
    expect(double.sent.map((r) => `${r.method} ${r.url.replace(S, ':s')}`)).toEqual(['GET /v1/stores/:s/content/form-submissions?page=1', 'DELETE /v1/stores/:s/content/form-submissions/f1']);
  });
});

describe('media calls', () => {
  const ITEM = { id: 'm1', kind: 'image', contentType: 'image/png', byteSize: 10, width: 2, height: 3, sha256: 'a'.repeat(64), url: 'http://media.stores.localhost/s/m1.png', createdAt: '2030-01-01T00:00:00.000Z' };

  it('lists a page by cursor, uploads raw bytes, and deletes', async () => {
    const { double, api } = setup();
    double.answer(200, { items: [ITEM], next: 'm1' });
    double.answer(201, ITEM);
    double.answer(204);
    const page = await api.media.list(S, { limit: 24, after: 'm0' });
    await api.media.upload(S, { bytes: new Uint8Array([1]), filename: 'a.png', contentType: 'image/png' });
    await api.media.remove(S, 'm1');
    expect(page.next).toBe('m1');
    expect(double.sent.map((r) => `${r.method} ${r.url.replace(S, ':s')}`)).toEqual(['GET /v1/stores/:s/media?limit=24&after=m0', 'POST /v1/stores/:s/media', 'DELETE /v1/stores/:s/media/m1']);
  });

  it('reads a list that has no next page', async () => {
    const { double, api } = setup();
    double.answer(200, { items: [] });
    expect((await api.media.list(S, {})).next).toBeUndefined();
  });
});

describe('account and stores', () => {
  it('reads the account and the stores', async () => {
    const { double, api } = setup();
    double.answer(200, { accountId: 'a', email: 'x@y.co', emailConfirmed: true, isPlatformAdmin: false, createdAt: '2030-01-01T00:00:00.000Z' });
    double.answer(200, [{ id: S, name: 'متجري', subdomain: 'mine', status: 'active', starred: false, paused: false, currency: 'SAR', locale: 'ar', role: 'owner', scopes: [], createdAt: '2030-01-01T00:00:00.000Z' }]);
    expect((await api.account.me()).email).toBe('x@y.co');
    expect((await api.stores.list())[0]?.currency).toBe('SAR');
    expect(double.sent.map((r) => r.url)).toEqual(['/v1/account', '/v1/stores']);
  });
});

describe('what a reference field says about its target', () => {
  it('sends the target type of an entry reference with the field, and reads it back in the type and in the form', async () => {
    const { double, api } = setup();
    const field = { key: 'partner', type: 'entry_ref', refType: 'branch', labelAr: 'شريك', labelEn: 'Partner', required: false, hidden: false };
    double.answer(201, { handle: 'link', nameAr: 'رابط', nameEn: 'Link', fields: [field], entryCount: 0, createdAt: '2030-01-01T00:00:00.000Z' });
    double.answer(200, {
      handle: 'link',
      name: { ar: 'رابط', en: 'Link' },
      fields: [{ key: 'partner', type: 'entry_ref', widget: 'entry_picker', label: { ar: 'شريك', en: 'Partner' }, required: false, validation: { refersTo: 'entry', refType: 'branch' } }],
    });
    const made = await api.content.createType(S, { handle: 'link', nameAr: 'رابط', nameEn: 'Link', fields: [{ key: 'partner', type: 'entry_ref', refType: 'branch', labelAr: 'شريك', labelEn: 'Partner' }] });
    const form = await api.content.form(S, 'link');
    expect(double.sent[0]?.body).toMatchObject({ fields: [{ key: 'partner', refType: 'branch' }] });
    expect(made.fields[0]?.refType).toBe('branch');
    expect(form.fields[0]?.validation.refType).toBe('branch');
  });
});
