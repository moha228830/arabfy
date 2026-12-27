// ZATCA's developer-portal gateway, in memory, as the sandbox answered when this app was built (spec 18.9). It checks what the real one was seen
// to check: the one-time password, the certificate request's own signature, the Basic credentials, and, for a document, that its hash is the
// hash of its canonical bytes and its signature verifies under the certificate it carries. It does not check the chain (the sandbox did not).
// A test queues answers for the reporting call to play the cases the real gateway makes (400, 303, 5xx, a timeout).
import { createHash, X509Certificate, verify } from 'node:crypto';
import { FetchGuardError, type GuardedFetch } from '../../src/kernel/http/fetch-guard.ts';
import { asObject, stubServer, type StubAnswer, type StubRequest, type StubServer } from '../payments/stubs/stub-http.ts';
import { issueCertificate } from './pki.ts';

export const ZATCA_TEST_OTP = '123345';

export interface FakeZatca extends StubServer {
  /** The answers the next reporting calls get, in order; after they are used up the real checks decide. */
  queueReport(...answers: readonly (StubAnswer | 'timeout')[]): void;
  /** The next compliance-check calls fail with this answer, once each. */
  queueCheck(...answers: readonly StubAnswer[]): void;
  /** Every document reported (accepted or not), as it arrived. */
  readonly reported: { readonly uuid: string; readonly hash: string; readonly xml: string; readonly status: number }[];
  /** How many reporting calls are in flight now, and the most there ever were at once. */
  inflight(): { readonly now: number; readonly peak: number };
  /** Holds every reporting call until `release()` is called (to look at what runs in parallel). */
  hold(): { release(): void };
  /** The secrets this server handed out, for a test that looks for them in the open. */
  readonly secrets: string[];
  setOtp(otp: string): void;
  /** Forgets the queued answers (a test file that shares one database between its tests starts each from a clean gateway). */
  reset(): void;
}

const json = (status: number, body: unknown): StubAnswer => ({ status, json: body });
const PASS = { validationResults: { infoMessages: [], warningMessages: [], errorMessages: [], status: 'PASS' }, reportingStatus: 'REPORTED' };

const text = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? String(value) : '');

const credentials = (request: StubRequest): { token: string; secret: string } | undefined => {
  const header = request.headers['authorization'] ?? '';
  if (!header.startsWith('Basic ')) return undefined;
  const [token, secret] = Buffer.from(header.slice(6), 'base64').toString('utf8').split(':');
  return token === undefined || secret === undefined ? undefined : { token, secret };
};

function canonicalOf(xml: string): string {
  return xml.replace(/^<\?xml[^>]*\?>/u, '').replace(/<ext:UBLExtensions>.*?<\/ext:UBLExtensions>/su, '').replace(/<cac:AdditionalDocumentReference><cbc:ID>QR<\/cbc:ID>.*?<\/cac:AdditionalDocumentReference>/su, '').replace(/<cac:Signature>.*?<\/cac:Signature>/su, '');
}

/** The document problems the real gateway reports as 400: a hash that is not the document's, or a signature that does not verify. */
function problem(body: { invoiceHash?: unknown; uuid?: unknown; invoice?: unknown }): StubAnswer | undefined {
  if (typeof body.invoice !== 'string' || typeof body.invoiceHash !== 'string' || typeof body.uuid !== 'string') return json(400, { errors: [{ code: 'Invalid-Request', message: 'Invalid Request' }] });
  const xml = Buffer.from(body.invoice, 'base64').toString('utf8');
  const hash = createHash('sha256').update(canonicalOf(xml)).digest('base64');
  const bad = (code: string, message: string): StubAnswer => json(400, { validationResults: { infoMessages: [], warningMessages: [], errorMessages: [{ type: 'ERROR', code, category: 'XSD', message, status: 'ERROR' }], status: 'ERROR' } });
  if (hash !== body.invoiceHash) return bad('invalid-invoice-hash', 'Invoice hash is not the hash of the invoice');
  const cert = /<ds:X509Certificate>(.*?)<\/ds:X509Certificate>/su.exec(xml)?.[1];
  const value = /<ds:SignatureValue>(.*?)<\/ds:SignatureValue>/su.exec(xml)?.[1];
  if (cert === undefined || value === undefined) return bad('invalid-signature', 'The invoice is not signed');
  const ok = verify('sha256', Buffer.from(hash, 'base64'), new X509Certificate(Buffer.from(cert, 'base64')).publicKey, Buffer.from(value, 'base64'));
  return ok ? undefined : bad('invalid-signature', 'The signature does not verify');
}

export function fakeZatca(): FakeZatca {
  let otp = ZATCA_TEST_OTP;
  let counter = 0;
  const issued = new Map<string, { csr: string; secret: string }>();
  const reportQueue: (StubAnswer | 'timeout')[] = [];
  const checkQueue: StubAnswer[] = [];
  const reported: FakeZatca['reported'] = [];
  const secrets: string[] = [];
  let now = 0;
  let peak = 0;
  let hold: Promise<void> | undefined;

  const known = (request: StubRequest): boolean => {
    const c = credentials(request);
    return c !== undefined && [...issued.values()].some((v) => v.secret === c.secret);
  };

  const issue = (csrBase64: string): StubAnswer => {
    const csr = Buffer.from(csrBase64, 'base64').toString('utf8');
    const made = issueCertificate(csr);
    counter += 1;
    const secret = `test-secret-${String(counter)}-${createHash('sha256').update(csr).digest('hex').slice(0, 16)}`;
    secrets.push(secret, made.token);
    issued.set(String(1234567890123 + counter), { csr, secret });
    return json(200, { requestID: 1234567890123 + counter, dispositionMessage: 'ISSUED', binarySecurityToken: made.token, secret });
  };

  const server: StubServer = stubServer((request) => {
    const path = request.path.replace(/^\/e-invoicing\/(developer-portal|simulation|core)/u, '');
    const body = asObject(request.json);
    if (path === '/compliance' && request.method === 'POST') {
      if ((request.headers['otp'] ?? '') === '') return json(400, { errors: [{ code: 'Missing-OTP', message: 'OTP is missing' }] });
      if (request.headers['otp'] !== otp) return json(400, { errors: [{ code: 'Invalid-OTP', message: 'Invalid OTP' }] });
      if (typeof body['csr'] !== 'string') return { status: 400 };
      return issue(body['csr']);
    }
    if (path === '/production/csids' && request.method === 'POST') {
      const id = text(body['compliance_request_id']);
      const entry = issued.get(id);
      if (entry === undefined || !known(request)) return json(401, { code: 'Unauthorized' });
      return issue(Buffer.from(entry.csr).toString('base64'));
    }
    if (path === '/production/csids' && request.method === 'PUT') {
      if (!known(request)) return json(401, { code: 'Unauthorized' });
      if ((request.headers['otp'] ?? '') !== otp) return json(400, { errors: [{ code: 'Invalid-OTP', message: 'Invalid OTP' }] });
      return issue(typeof body['csr'] === 'string' ? body['csr'] : '');
    }
    if (path === '/compliance/invoices') {
      if (!known(request)) return json(401, { code: 'Unauthorized' });
      const queued = checkQueue.shift();
      return queued ?? problem(body) ?? json(200, PASS);
    }
    if (path === '/invoices/reporting/single') {
      if (!known(request)) return json(401, { code: 'Unauthorized' });
      const queued = reportQueue.shift();
      const answer = queued === 'timeout' ? { status: 599 } : (queued ?? problem(body) ?? json(200, PASS));
      reported.push({ uuid: text(body['uuid']), hash: text(body['invoiceHash']), xml: Buffer.from(text(body['invoice']), 'base64').toString('utf8'), status: answer.status });
      return answer;
    }
    return { status: 404 };
  });
  // Concurrency, holding and a call that never answers are the wire's, so they live around the fetch, not in the handler.
  const inner = server.fetch;
  const wired: GuardedFetch = async (url, options) => {
    const isReport = String(url).includes('/invoices/reporting/');
    if (isReport) {
      now += 1;
      peak = Math.max(peak, now);
    }
    try {
      if (isReport && hold !== undefined) await hold;
      const answer = await inner(url, options);
      if (answer.status === 599) throw new FetchGuardError('timeout');
      return answer;
    } finally {
      if (isReport) now -= 1;
    }
  };
  return Object.assign(server, {
    fetch: wired,
    queueReport: (...answers: readonly (StubAnswer | 'timeout')[]) => void reportQueue.push(...answers),
    queueCheck: (...answers: readonly StubAnswer[]) => void checkQueue.push(...answers),
    reported,
    secrets,
    inflight: () => ({ now, peak }),
    hold: () => {
      const gate = Promise.withResolvers<void>();
      hold = gate.promise;
      return {
        release: () => {
          gate.resolve();
          hold = undefined;
        },
      };
    },
    reset: () => {
      reportQueue.length = 0;
      checkQueue.length = 0;
    },
    setOtp: (next: string) => {
      otp = next;
    },
  }) as FakeZatca;
}

export { PASS as PASS_ANSWER };
