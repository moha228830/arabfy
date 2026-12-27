// The merchant's e-invoicing routes (spec 18.9): the unit and its onboarding steps, and the documents' ZATCA state. Every one is a `store`
// route (another store's id is a 404 before the handler runs), and the scope declared here is the scope the use case demands again.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { EinvoiceService } from '../application/service.ts';
import { ENVIRONMENTS, EXEMPTION_CODES } from '../application/vocabulary.ts';

export type EinvoiceApi = Pick<EinvoiceService, 'unit' | 'saveDetails' | 'requestCsid' | 'runChecks' | 'activate' | 'renew' | 'submissions' | 'statusOf' | 'attention'>;

const READ_SETTINGS = { kind: 'store', scope: 'read_settings', storeParam: 'storeId' } as const;
const WRITE_SETTINGS = { kind: 'store', scope: 'write_settings', storeParam: 'storeId' } as const;
const READ_ORDERS = { kind: 'store', scope: 'read_orders', storeParam: 'storeId' } as const;
const STORE = '/v1/stores/:storeId/einvoice';

const DETAILS = z.strictObject({
  environment: z.enum(ENVIRONMENTS),
  unitName: z.string().max(100),
  branch: z.string().max(100),
  industry: z.string().max(100),
  shortAddress: z.string().max(20),
  street: z.string().max(150),
  buildingNumber: z.string().max(4),
  district: z.string().max(100),
  city: z.string().max(100),
  postalCode: z.string().max(5),
  idScheme: z.enum(['CRN', 'MOM', 'MLS', '700', 'SAG', 'OTH']),
  idNumber: z.string().max(30),
  exemptionCode: z.enum(EXEMPTION_CODES),
});
const OTP = z.strictObject({ otp: z.string().max(10) });
const LIST = z.object({ filter: z.enum(['attention', 'all']).optional(), limit: z.coerce.number().int().optional(), cursor: z.string().max(40).optional() });
const STATUS = z.object({ kind: z.enum(['invoice', 'credit_note']), ids: z.string().max(4000) });

export function einvoiceRoutes({ einvoice }: { readonly einvoice: EinvoiceApi }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(`${STORE}/unit`, READ_SETTINGS, ({ actor }) => einvoice.unit(actor));
    routes.put(`${STORE}/unit`, WRITE_SETTINGS, ({ actor, request }) => einvoice.saveDetails(actor, parseInput(DETAILS, request.body)));
    routes.post(`${STORE}/unit/csid`, WRITE_SETTINGS, ({ actor, request }) => einvoice.requestCsid(actor, parseInput(OTP, request.body).otp));
    routes.post(`${STORE}/unit/checks`, WRITE_SETTINGS, ({ actor }) => einvoice.runChecks(actor));
    routes.post(`${STORE}/unit/activate`, WRITE_SETTINGS, ({ actor }) => einvoice.activate(actor));
    routes.post(`${STORE}/unit/renew`, WRITE_SETTINGS, ({ actor, request }) => einvoice.renew(actor, parseInput(OTP, request.body).otp));

    routes.get(`${STORE}/submissions`, READ_ORDERS, ({ actor, request }) => einvoice.submissions(actor, parseInput(LIST, request.query)));
    routes.get(`${STORE}/status`, READ_ORDERS, ({ actor, request }) => {
      const input = parseInput(STATUS, request.query);
      return einvoice.statusOf(actor, input.kind, input.ids.split(',').filter((id) => id !== ''));
    });
    routes.get(`${STORE}/attention`, READ_ORDERS, ({ actor }) => einvoice.attention(actor));
  };
}
