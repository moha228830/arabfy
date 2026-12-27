// The calls to ZATCA's gateway (spec 18.9), through the one door the app is given. The paths are the developer portal's published ones, each
// confirmed against the sandbox's own answers (spec 18.9 lists what it confirmed and what it could not). An answer that is not understood is
// never taken for success: only an answer ZATCA gave in its own words counts.
import { z } from 'zod';
import type { AppRuntime } from '../../modules/apps/index.ts';
import type { Environment, Failure, Reported, ReportKind, ZatcaMessage } from '../../modules/einvoice/index.ts';

export const ZATCA_HOST = 'gw-fatoora.zatca.gov.sa';
const BASES: Readonly<Record<Environment, string>> = {
  sandbox: `https://${ZATCA_HOST}/e-invoicing/developer-portal`,
  simulation: `https://${ZATCA_HOST}/e-invoicing/simulation`,
  production: `https://${ZATCA_HOST}/e-invoicing/core`,
};

export interface Credentials {
  readonly token: string;
  readonly secret: string;
}

const ISSUED = z.looseObject({ requestID: z.union([z.string(), z.number()]), binarySecurityToken: z.string().min(8), secret: z.string().min(1) });
const MESSAGE = z.looseObject({ type: z.string().optional(), code: z.string().optional(), message: z.string().optional() });
const VALIDATION = z.looseObject({
  infoMessages: z.array(MESSAGE).optional(),
  warningMessages: z.array(MESSAGE).optional(),
  errorMessages: z.array(MESSAGE).optional(),
  status: z.string().optional(),
});
const BODY = z.looseObject({ validationResults: VALIDATION.optional(), reportingStatus: z.string().optional(), errors: z.array(MESSAGE).optional() });

const basic = (c: Credentials): string => `Basic ${Buffer.from(`${c.token}:${c.secret}`).toString('base64')}`;

const kindOf = (type: string | undefined, fallback: ZatcaMessage['type']): ZatcaMessage['type'] => {
  const lower = (type ?? '').toLowerCase();
  return lower === 'error' || lower === 'warning' || lower === 'info' ? lower : fallback;
};

/** ZATCA's own words from an answer, kept as they are (the codes and the English messages), each at most 400 characters. */
const pick = (list: readonly z.infer<typeof MESSAGE>[] | undefined, fallback: ZatcaMessage['type']): ZatcaMessage[] =>
  (list ?? []).map((m) => ({ type: kindOf(m.type, fallback), code: (m.code ?? '').slice(0, 100), message: (m.message ?? '').slice(0, 400) }));

export function messagesOf(json: unknown): ZatcaMessage[] {
  const parsed = BODY.safeParse(json);
  if (!parsed.success) return [];
  const { validationResults, errors } = parsed.data;
  return [...pick(validationResults?.errorMessages, 'error'), ...pick(validationResults?.warningMessages, 'warning'), ...pick(errors, 'error')];
}

export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: Failure; readonly unreachable: boolean };

const unreachable = (code = 'unreachable'): Outcome<never> => ({ ok: false, failure: { code, messages: [] }, unreachable: true });

/** One call; a call that cannot be made (a timeout, an open breaker, a refused door) is `unreachable`, which is not a verdict. */
async function call(runtime: AppRuntime, environment: Environment, method: 'POST' | 'PUT', path: string, headers: Record<string, string>, json: unknown): Promise<{ readonly status: number; readonly json: unknown } | undefined> {
  try {
    const answer = await runtime.http.request({ method, url: `${BASES[environment]}${path}`, headers: { 'accept-version': 'V2', 'accept-language': 'en', ...headers }, json });
    return { status: answer.status, json: answer.json };
  } catch {
    return undefined;
  }
}

function refusal(status: number, json: unknown, otp: boolean): Outcome<never> {
  if (status >= 500 || status === 429) return unreachable(`http_${String(status)}`);
  const messages = messagesOf(json);
  const codes = messages.map((m) => m.code.toLowerCase());
  const code = otp && codes.some((c) => c.includes('otp')) ? 'otp_rejected' : status === 401 || status === 403 ? 'unauthorized' : 'rejected';
  return { ok: false, failure: { code, messages }, unreachable: false };
}

function issued(status: number, json: unknown, otp: boolean): Outcome<{ requestId: string; token: string; secret: string }> {
  const parsed = ISSUED.safeParse(json);
  if (status === 200 && parsed.success) return { ok: true, value: { requestId: String(parsed.data.requestID), token: parsed.data.binarySecurityToken, secret: parsed.data.secret } };
  return status === 200 ? { ok: false, failure: { code: 'unreadable_answer', messages: [] }, unreachable: false } : refusal(status, json, otp);
}

const csrBody = (csrPem: string): { csr: string } => ({ csr: Buffer.from(csrPem).toString('base64') });

export async function askComplianceCsid(runtime: AppRuntime, environment: Environment, csrPem: string, otp: string): Promise<Outcome<{ requestId: string; token: string; secret: string }>> {
  const answer = await call(runtime, environment, 'POST', '/compliance', { otp }, csrBody(csrPem));
  return answer === undefined ? unreachable() : issued(answer.status, answer.json, true);
}

export async function askProductionCsid(runtime: AppRuntime, environment: Environment, compliance: Credentials, requestId: string): Promise<Outcome<{ requestId: string; token: string; secret: string }>> {
  const answer = await call(runtime, environment, 'POST', '/production/csids', { authorization: basic(compliance) }, { compliance_request_id: requestId });
  return answer === undefined ? unreachable() : issued(answer.status, answer.json, false);
}

export async function askRenewal(runtime: AppRuntime, environment: Environment, production: Credentials, csrPem: string, otp: string): Promise<Outcome<{ requestId: string; token: string; secret: string }>> {
  const answer = await call(runtime, environment, 'PUT', '/production/csids', { authorization: basic(production), otp }, csrBody(csrPem));
  return answer === undefined ? unreachable() : issued(answer.status, answer.json, true);
}

/** One document through the compliance check: passes only on ZATCA's own PASS (a warning is kept and does not fail it). */
export async function checkCompliance(runtime: AppRuntime, environment: Environment, compliance: Credentials, doc: { readonly uuid: string; readonly hash: string; readonly xml: string }): Promise<Outcome<null>> {
  const answer = await call(runtime, environment, 'POST', '/compliance/invoices', { authorization: basic(compliance) }, { invoiceHash: doc.hash, uuid: doc.uuid, invoice: Buffer.from(doc.xml).toString('base64') });
  if (answer === undefined) return unreachable();
  if (answer.status >= 500 || answer.status === 429) return unreachable(`http_${String(answer.status)}`);
  const parsed = BODY.safeParse(answer.json);
  const status = parsed.success ? parsed.data.validationResults?.status : undefined;
  if (answer.status === 200 && (status === 'PASS' || status === 'WARNING')) return { ok: true, value: null };
  return { ok: false, failure: { code: 'check_failed', messages: messagesOf(answer.json) }, unreachable: false };
}

const REPORT_KINDS: Readonly<Record<number, ReportKind>> = { 200: 'accepted', 202: 'accepted_with_warnings', 400: 'invalid', 303: 'clearance_required' };

/** The reporting of one simplified document, as ZATCA answered it. Anything that is not one of its four answers is `unavailable`: tried again. */
export async function reportDocument(runtime: AppRuntime, environment: Environment, production: Credentials, doc: { readonly uuid: string; readonly hash: string; readonly xml: string }): Promise<Reported> {
  const answer = await call(runtime, environment, 'POST', '/invoices/reporting/single', { authorization: basic(production), 'clearance-status': '0' }, { invoiceHash: doc.hash, uuid: doc.uuid, invoice: Buffer.from(doc.xml).toString('base64') });
  if (answer === undefined) return { kind: 'unavailable', status: null, messages: [] };
  const kind = REPORT_KINDS[answer.status];
  return { kind: kind ?? 'unavailable', status: answer.status, messages: messagesOf(answer.json) };
}
