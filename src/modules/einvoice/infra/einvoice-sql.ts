// The e-invoicing module's statements, on ONE store's transaction (spec 18.9). The private key and the certificates are not here.
import { sql } from 'kysely';
import { z } from 'zod';
import type { Tx } from '../../../kernel/db/index.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { ExemptionCode } from '../domain/document.ts';
import { isOverdue, type SubmissionState, type ZatcaMessage } from '../domain/submission.ts';
import type { Environment, Failure, Step, Unit, UnitState } from '../domain/unit.ts';
import type { Attention, Claimed, EinvoiceTx, StatusView, SubmissionView } from '../application/ports.ts';

interface UnitRow {
  readonly id: string;
  readonly environment: string;
  readonly state: string;
  readonly unit_name: string;
  readonly branch: string;
  readonly industry: string;
  readonly short_address: string;
  readonly street: string;
  readonly building_number: string;
  readonly district: string;
  readonly city: string;
  readonly postal_code: string;
  readonly id_scheme: string;
  readonly id_number: string;
  readonly exemption_code: string;
  readonly compliance_request_id: string;
  readonly failed_step: string | null;
  readonly failure: unknown;
  readonly icv: string;
  readonly pih: string;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface SubmissionRow {
  readonly id: string;
  readonly icv: string;
  readonly document_kind: string;
  readonly document_id: string;
  readonly document_number: string;
  readonly issued_at: Date;
  readonly state: string;
  readonly attempts: number;
  readonly last_error: string;
  readonly http_status: number | null;
  readonly answer: unknown;
  readonly answered_at: Date | null;
}

const ENVIRONMENT_SET: readonly string[] = ['sandbox', 'simulation', 'production'];
const STATES: readonly UnitState[] = ['draft', 'csid_issued', 'checked', 'active'];
const SUBMISSION_SET: readonly SubmissionState[] = ['pending', 'reported', 'warnings', 'rejected'];
const STEP_SET: readonly Step[] = ['csid', 'checks', 'activate', 'renew'];
const SCHEMES = ['CRN', 'MOM', 'MLS', '700', 'SAG', 'OTH'] as const;
const CODES: readonly ExemptionCode[] = ['VATEX-SA-29', 'VATEX-SA-29-7', 'VATEX-SA-30'];

function unreadable(what: string): never {
  throw new AppError('internal', 'einvoice.unreadable_row', { details: { what } });
}

const KEPT = z.looseObject({
  code: z.string().optional(),
  messages: z.array(z.looseObject({ type: z.string().optional(), code: z.string().optional(), message: z.string().optional() })).optional(),
});

/** What ZATCA said, as it was kept (a column of JSON): read back with a schema, so a row that is not ours is not trusted. */
const keptOf = (value: unknown): { readonly code: string; readonly messages: ZatcaMessage[] } => {
  const parsed = KEPT.safeParse(value);
  if (!parsed.success) return { code: '', messages: [] };
  return {
    code: parsed.data.code ?? '',
    messages: (parsed.data.messages ?? []).map((m): ZatcaMessage => ({ type: m.type === 'error' || m.type === 'warning' ? m.type : 'info', code: m.code ?? '', message: m.message ?? '' })),
  };
};
const messagesOf = (value: unknown): ZatcaMessage[] => keptOf(value).messages;

function unitOf(r: UnitRow): Unit {
  const environment = ENVIRONMENT_SET.find((e): e is Environment => e === r.environment);
  const state = STATES.find((s) => s === r.state);
  const scheme = SCHEMES.find((s) => s === r.id_scheme);
  const exemption = CODES.find((c) => c === r.exemption_code);
  if (environment === undefined || state === undefined || scheme === undefined || exemption === undefined) return unreadable('unit');
  const step = r.failed_step === null ? null : (STEP_SET.find((s) => s === r.failed_step) ?? null);
  const failure: Failure | null = r.failure === null ? null : keptOf(r.failure);
  return {
    id: r.id,
    environment,
    state,
    unitName: r.unit_name,
    branch: r.branch,
    industry: r.industry,
    shortAddress: r.short_address,
    street: r.street,
    buildingNumber: r.building_number,
    district: r.district,
    city: r.city,
    postalCode: r.postal_code,
    idScheme: scheme,
    idNumber: r.id_number,
    exemptionCode: exemption,
    complianceRequestId: r.compliance_request_id,
    failedStep: step,
    failure,
    icv: BigInt(r.icv),
    pih: r.pih,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function viewOf(r: SubmissionRow, now: Date): SubmissionView {
  const state = SUBMISSION_SET.find((s) => s === r.state);
  const kind = r.document_kind === 'invoice' || r.document_kind === 'credit_note' ? r.document_kind : undefined;
  if (state === undefined || kind === undefined) return unreadable('submission');
  return {
    id: r.id,
    icv: r.icv,
    kind,
    documentId: r.document_id,
    number: r.document_number,
    issuedAt: r.issued_at,
    state,
    overdue: isOverdue(state, r.issued_at, now),
    attempts: r.attempts,
    lastError: r.last_error,
    httpStatus: r.http_status,
    messages: messagesOf(r.answer),
    answeredAt: r.answered_at,
  };
}

const UNIT_COLUMNS = sql.raw(`id, environment, state, unit_name, branch, industry, short_address, street, building_number, district, city, postal_code, id_scheme, id_number,
  exemption_code, compliance_request_id, failed_step, failure, icv::text AS icv, pih, created_at, updated_at`);
const SUBMISSION_COLUMNS = sql.raw('id, icv::text AS icv, document_kind, document_id, document_number, issued_at, state, attempts, last_error, http_status, answer, answered_at');

export function einvoiceMethods(tx: Tx, storeId: string): EinvoiceTx {
  return {
    async taxFacts() {
      const r = await sql<{ registered: boolean; country: string | null; tax_number: string; seller_name_ar: string; seller_name_en: string; currency: string }>`
        SELECT coalesce(t.registered, false) AS registered, t.country, coalesce(t.tax_number, '') AS tax_number, coalesce(t.seller_name_ar, '') AS seller_name_ar,
               coalesce(t.seller_name_en, '') AS seller_name_en, p.currency
          FROM store_profile p LEFT JOIN store_tax_settings t ON t.store_id = p.store_id WHERE p.store_id = ${storeId}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : { registered: row.registered, country: row.country, currency: row.currency, taxNumber: row.tax_number, sellerNameAr: row.seller_name_ar, sellerNameEn: row.seller_name_en };
    },

    async unit(lock) {
      const r = lock
        ? await sql<UnitRow>`SELECT ${UNIT_COLUMNS} FROM einvoice_units WHERE store_id = ${storeId} FOR UPDATE`.execute(tx)
        : await sql<UnitRow>`SELECT ${UNIT_COLUMNS} FROM einvoice_units WHERE store_id = ${storeId}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : unitOf(row);
    },

    async insertUnit(id, d, at) {
      await sql`
        INSERT INTO einvoice_units (store_id, id, environment, unit_name, branch, industry, short_address, street, building_number, district, city, postal_code, id_scheme, id_number, exemption_code, created_at, updated_at)
        VALUES (${storeId}, ${id}::uuid, ${d.environment}, ${d.unitName}, ${d.branch}, ${d.industry}, ${d.shortAddress}, ${d.street}, ${d.buildingNumber}, ${d.district}, ${d.city}, ${d.postalCode}, ${d.idScheme}, ${d.idNumber}, ${d.exemptionCode}, ${at}::timestamptz, ${at}::timestamptz)`.execute(tx);
    },

    async updateDetails(d, at) {
      await sql`
        UPDATE einvoice_units SET environment = ${d.environment}, unit_name = ${d.unitName}, branch = ${d.branch}, industry = ${d.industry}, short_address = ${d.shortAddress}, street = ${d.street},
               building_number = ${d.buildingNumber}, district = ${d.district}, city = ${d.city}, postal_code = ${d.postalCode}, id_scheme = ${d.idScheme}, id_number = ${d.idNumber},
               exemption_code = ${d.exemptionCode}, updated_at = ${at}::timestamptz WHERE store_id = ${storeId}`.execute(tx);
    },

    async markStep(patch, at) {
      await sql`
        UPDATE einvoice_units SET state = coalesce(${patch.state ?? null}, state), compliance_request_id = coalesce(${patch.complianceRequestId ?? null}, compliance_request_id),
               failed_step = ${patch.failedStep}, failure = ${patch.failure === null ? null : JSON.stringify(patch.failure)}::jsonb, updated_at = ${at}::timestamptz
         WHERE store_id = ${storeId}`.execute(tx);
    },

    async nextPending() {
      const r = await sql<{ document_kind: string; document_id: string; issued_at: Date }>`
        SELECT document_kind, document_id, issued_at FROM einvoice_pending WHERE store_id = ${storeId} ORDER BY issued_at, document_kind, document_id LIMIT 1`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) return undefined;
      if (row.document_kind !== 'invoice' && row.document_kind !== 'credit_note') return unreadable('pending');
      return { kind: row.document_kind, id: row.document_id, issuedAt: row.issued_at };
    },

    async insertSubmission(row, at) {
      await sql`
        INSERT INTO einvoice_submissions (store_id, id, unit_id, icv, pih, document_kind, document_id, document_number, uuid, issued_at, xml, hash, qr, next_attempt_at, created_at)
        VALUES (${storeId}, ${row.id}::uuid, ${row.unitId}::uuid, ${row.icv.toString()}::bigint, ${row.pih}, ${row.kind}, ${row.documentId}::uuid, ${row.documentNumber}, ${row.uuid}::uuid,
                ${row.issuedAt}::timestamptz, ${row.signed.xml}, ${row.signed.hash}, ${row.signed.qr}, ${at}::timestamptz, ${at}::timestamptz)`.execute(tx);
    },

    async dropPending(kind, id) {
      await sql`DELETE FROM einvoice_pending WHERE store_id = ${storeId} AND document_kind = ${kind} AND document_id = ${id}::uuid`.execute(tx);
    },

    async moveChain(unitId, icv, hash) {
      await sql`UPDATE einvoice_units SET icv = ${icv.toString()}::bigint, pih = ${hash} WHERE store_id = ${storeId} AND id = ${unitId}::uuid`.execute(tx);
    },

    async claimDue(now, until, limit) {
      const r = await sql<{ id: string; icv: string; uuid: string; hash: string; xml: string; attempts: number; environment: string }>`
        UPDATE einvoice_submissions s SET attempts = s.attempts + 1, claimed_until = ${until}::timestamptz
         WHERE s.store_id = ${storeId} AND s.id IN (
           SELECT d.id FROM einvoice_submissions d
            WHERE d.store_id = ${storeId} AND d.state = 'pending' AND d.next_attempt_at <= ${now}::timestamptz AND (d.claimed_until IS NULL OR d.claimed_until <= ${now}::timestamptz)
            ORDER BY d.icv LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        RETURNING s.id, s.icv::text AS icv, s.uuid, s.hash, s.xml, s.attempts, (SELECT u.environment FROM einvoice_units u WHERE u.store_id = s.store_id AND u.id = s.unit_id) AS environment`.execute(tx);
      return r.rows
        .toSorted((a, b) => (BigInt(a.icv) < BigInt(b.icv) ? -1 : 1))
        .map((row): Claimed => {
          const environment = ENVIRONMENT_SET.find((e): e is Environment => e === row.environment);
          if (environment === undefined) return unreadable('environment');
          return { id: row.id, environment, uuid: row.uuid, hash: row.hash, xml: row.xml, attempts: row.attempts };
        });
    },

    async recordAnswer(id, update) {
      const code = update.state === 'pending' ? (update.reported.status === null ? 'unavailable' : `http_${String(update.reported.status)}`) : '';
      const answer = JSON.stringify({ kind: update.reported.kind, messages: update.reported.messages });
      await sql`
        UPDATE einvoice_submissions SET state = ${update.state}, http_status = ${update.reported.status}, answer = ${answer}::jsonb, last_error = ${code}, claimed_until = NULL,
               next_attempt_at = ${update.nextAt}::timestamptz, answered_at = CASE WHEN ${update.state} = 'pending' THEN NULL ELSE ${update.at}::timestamptz END
         WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
    },

    async submissions(filter: Attention, before, limit, now) {
      const cursor = before?.toString() ?? null;
      const r = await sql<SubmissionRow>`
        SELECT ${SUBMISSION_COLUMNS} FROM einvoice_submissions
         WHERE store_id = ${storeId} AND (${cursor}::bigint IS NULL OR icv < ${cursor}::bigint)
           AND (${filter} = 'all' OR state = 'rejected' OR (state = 'pending' AND issued_at < ${now}::timestamptz - interval '24 hours'))
         ORDER BY icv DESC LIMIT ${limit}`.execute(tx);
      return r.rows.map((row) => viewOf(row, now));
    },

    async statusOf(kind, ids, now) {
      if (ids.length === 0) return new Map<string, StatusView>();
      const r = await sql<{ document_id: string; state: string; issued_at: Date }>`
        SELECT document_id, state, issued_at FROM einvoice_submissions WHERE store_id = ${storeId} AND document_kind = ${kind} AND document_id = ANY(${[...ids]}::uuid[])`.execute(tx);
      const queued = await sql<{ document_id: string }>`
        SELECT document_id FROM einvoice_pending WHERE store_id = ${storeId} AND document_kind = ${kind} AND document_id = ANY(${[...ids]}::uuid[])`.execute(tx);
      const out = new Map<string, StatusView>(queued.rows.map((q): [string, StatusView] => [q.document_id, { state: 'queued', overdue: false }]));
      for (const row of r.rows) {
        const state = SUBMISSION_SET.find((s) => s === row.state);
        if (state !== undefined) out.set(row.document_id, { state, overdue: isOverdue(state, row.issued_at, now) });
      }
      return out;
    },

    async openWork() {
      const r = await sql<{ n: string }>`
        SELECT ((SELECT count(*) FROM einvoice_pending WHERE store_id = ${storeId}) + (SELECT count(*) FROM einvoice_submissions WHERE store_id = ${storeId} AND state = 'pending'))::text AS n`.execute(tx);
      return Number(r.rows[0]?.n ?? '0');
    },

    async counts(now) {
      const r = await sql<{ rejected: string; overdue: string; pending: string }>`
        SELECT count(*) FILTER (WHERE state = 'rejected')::text AS rejected,
               count(*) FILTER (WHERE state = 'pending' AND issued_at < ${now}::timestamptz - interval '24 hours')::text AS overdue,
               count(*) FILTER (WHERE state = 'pending')::text AS pending
          FROM einvoice_submissions WHERE store_id = ${storeId}`.execute(tx);
      const row = r.rows[0];
      return { rejected: Number(row?.rejected ?? '0'), overdue: Number(row?.overdue ?? '0'), pending: Number(row?.pending ?? '0') };
    },
  };
}
