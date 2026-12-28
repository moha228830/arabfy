// The affiliates module's merchant route plugin with test doubles for its use cases, for the generated route tests (TEN-4, TEN-5, SEC-3, PLT-1,
// PLT-3). The doubles answer a fixed value and never touch a database: what the routes do with the real use cases is asked
// over HTTP in test/affiliates/affiliates.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { affiliateRoutes } from '../../src/modules/affiliates/http/routes.ts';
import type { AffiliateService } from '../../src/modules/affiliates/application/service.ts';
import { DEFAULT_AFFILIATE_SETTINGS, type AffiliateSummary, type Statement } from '../../src/modules/affiliates/domain/types.ts';

const WHEN = new Date('2030-01-01T00:00:00.000Z');
const ID = '99999999-9999-4999-8999-999999999999';

const AFFILIATE: AffiliateSummary = { id: ID, name: 'double', phone: '', email: '', code: 'double', ratePercent: '10', enabled: true, hasPage: false, createdAt: WHEN, pendingMinor: '0', payableMinor: '0', paidMinor: '0', orders: 0, clicks: 0 };
const STATEMENT: Statement = { affiliate: AFFILIATE, currency: 'SAR', lines: [], payouts: [], pendingMinor: '0', payableMinor: '0', paidMinor: '0' };

const AFFILIATES_DOUBLE: AffiliateService = {
  settings: () => Promise.resolve(DEFAULT_AFFILIATE_SETTINGS),
  saveSettings: () => Promise.resolve(DEFAULT_AFFILIATE_SETTINGS),
  list: () => Promise.resolve([AFFILIATE]),
  subdomain: () => Promise.resolve('double-shop'),
  create: () => Promise.resolve(AFFILIATE),
  update: () => Promise.resolve(AFFILIATE),
  remove: () => Promise.resolve(),
  statement: () => Promise.resolve(STATEMENT),
  pay: () => Promise.resolve(STATEMENT),
  issueLink: () => Promise.resolve({ token: 'double' }),
  revokeLink: () => Promise.resolve(),
  publicStatement: () => Promise.resolve(undefined),
  visit: () => Promise.resolve(undefined),
  attachCart: () => Promise.resolve(),
};

export const AFFILIATES_ROUTE_PLUGINS: readonly RoutePlugin[] = [affiliateRoutes({ affiliates: AFFILIATES_DOUBLE, urls: { scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test' } })];
