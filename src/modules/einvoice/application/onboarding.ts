// Getting a store's unit from nothing to a production certificate (spec 18.9, ZTC-7): four steps the merchant sees one by one.
//   save    the environment and the details the certificate request and the XML need (and the app is installed)
//   csid    a key and a request are made, the one-time password from the Fatoora portal buys the compliance certificate
//   checks  one sample of each document the store will issue goes through ZATCA's compliance check
//   activate  the compliance certificate buys the production certificate, and the app is turned on
//   renew   a new request and a new one-time password buy a new production certificate
// The key and the certificates go straight to the sealed secrets store; the password is used once and kept nowhere. A step that fails is
// written on the unit (what ZATCA said, in its own words) so the screen can say what failed and what to do; it never writes a key.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { MOVES, checkDetails, checkOtp, type Failure, type Step, type Unit, type UnitDetails } from '../domain/unit.ts';
import { asActor, eligibleFacts, type Context } from './context.ts';
import type { StepResult, TaxFacts, TaxInvoicer } from './ports.ts';
import { viewOf, type UnitView } from './views.ts';

export function readUnit(ctx: Context, actor: Actor | undefined): Promise<UnitView> {
  return asActor(ctx, actor, 'read_settings', async (tx) => viewOf(await tx.taxFacts(), await tx.unit(false)));
}

export async function saveDetails(ctx: Context, actor: Actor | undefined, input: UnitDetails): Promise<UnitView> {
  const details = checkDetails(input);
  const who = await asActor(ctx, actor, 'write_settings', async (tx, w) => {
    eligibleFacts(await tx.taxFacts());
    const unit = await tx.unit(true);
    if (unit !== undefined && unit.state !== 'draft') throw new AppError('conflict', 'einvoice.unit_locked');
    return w;
  });
  await ctx.apps(who).ensureInstalled(who);
  return ctx.repository.inStore(who.storeId, async (tx) => {
    const at = ctx.clock.now();
    const unit = await tx.unit(true);
    if (unit === undefined) await tx.insertUnit(ctx.newId(), details, at);
    else if (unit.state === 'draft') await tx.updateDetails(details, at);
    else throw new AppError('conflict', 'einvoice.unit_locked');
    return viewOf(await tx.taxFacts(), await tx.unit(false));
  });
}

interface Started {
  readonly who: Actor;
  readonly unit: Unit;
  readonly facts: TaxFacts;
}

/** The step's actor and unit, refused when the unit is not where the step starts from. */
async function start(ctx: Context, actor: Actor | undefined, step: Step): Promise<Started> {
  return asActor(ctx, actor, 'write_settings', async (tx, who) => {
    const facts = eligibleFacts(await tx.taxFacts());
    const unit = await tx.unit(false);
    if (unit === undefined) throw new AppError('conflict', 'einvoice.no_unit');
    if (!MOVES[step].from.includes(unit.state)) throw new AppError('conflict', 'einvoice.step_order', { details: { step, state: unit.state } });
    return { who, unit, facts };
  }).then(async (started) => {
    // A unit set up before and an app removed since (before its certificates were bought): the app is installed again.
    if (step !== 'renew') await ctx.apps(started.who).ensureInstalled(started.who);
    return started;
  });
}

async function invoicerOf(ctx: Context, storeId: string): Promise<TaxInvoicer> {
  const invoicer = await ctx.invoicers.invoicerFor(storeId, 'setup');
  if (invoicer === undefined) throw new AppError('conflict', 'einvoice.app_not_ready');
  return invoicer;
}

/** Writes what failed on the unit (in a transaction of its own, so a refusal leaves its trace) and raises the refusal. */
async function failed(ctx: Context, storeId: string, step: Step, result: Extract<StepResult<unknown>, { ok: false }>): Promise<never> {
  const failure: Failure = result.failure;
  await ctx.repository.inStore(storeId, (tx) => tx.markStep({ failedStep: step, failure }, ctx.clock.now()));
  throw new AppError(result.unreachable ? 'unavailable' : 'unprocessable', `einvoice.${step}_failed`, { details: { code: failure.code } });
}

const done = (ctx: Context, storeId: string): Promise<UnitView> => ctx.repository.inStore(storeId, async (tx) => viewOf(await tx.taxFacts(), await tx.unit(false)));

export async function requestCsid(ctx: Context, actor: Actor | undefined, otp: string): Promise<UnitView> {
  const code = checkOtp(otp);
  const { who, unit, facts } = await start(ctx, actor, 'csid');
  const invoicer = await invoicerOf(ctx, who.storeId);
  const made = invoicer.makeCsr({ environment: unit.environment, unitId: unit.id, taxNumber: facts.taxNumber, organization: facts.sellerNameEn !== '' ? facts.sellerNameEn : facts.sellerNameAr, identity: unit });
  const result = await invoicer.complianceCsid({ environment: unit.environment, csr: made.csr, otp: code });
  if (!result.ok) return failed(ctx, who.storeId, 'csid', result);
  // The key is sealed first: a unit that says "the certificate is held" never lacks the key that goes with it.
  await ctx.apps(who).keep(who, { private_key: made.privateKeyPem, compliance_csid: result.value.token, compliance_secret: result.value.secret });
  await ctx.repository.inStore(who.storeId, (tx) => tx.markStep({ state: 'csid_issued', complianceRequestId: result.value.requestId, failedStep: null, failure: null }, ctx.clock.now()));
  return done(ctx, who.storeId);
}

export async function runChecks(ctx: Context, actor: Actor | undefined): Promise<UnitView> {
  const { who, unit, facts } = await start(ctx, actor, 'checks');
  const invoicer = await invoicerOf(ctx, who.storeId);
  const result = await invoicer.checkSamples({ environment: unit.environment, now: ctx.clock.now(), unitId: unit.id, seller: { taxNumber: facts.taxNumber, nameAr: facts.sellerNameAr, nameEn: facts.sellerNameEn }, identity: unit });
  if (!result.ok) return failed(ctx, who.storeId, 'checks', result);
  await ctx.repository.inStore(who.storeId, (tx) => tx.markStep({ state: 'checked', failedStep: null, failure: null }, ctx.clock.now()));
  return done(ctx, who.storeId);
}

export async function activate(ctx: Context, actor: Actor | undefined): Promise<UnitView> {
  const { who, unit } = await start(ctx, actor, 'activate');
  const invoicer = await invoicerOf(ctx, who.storeId);
  const result = await invoicer.productionCsid({ environment: unit.environment, requestId: unit.complianceRequestId });
  if (!result.ok) return failed(ctx, who.storeId, 'activate', result);
  const apps = ctx.apps(who);
  await apps.keep(who, { csid: result.value.token, csid_secret: result.value.secret, compliance_csid: '', compliance_secret: '' });
  await apps.enable(who);
  await ctx.repository.inStore(who.storeId, (tx) => tx.markStep({ state: 'active', failedStep: null, failure: null }, ctx.clock.now()));
  return done(ctx, who.storeId);
}

export async function renew(ctx: Context, actor: Actor | undefined, otp: string): Promise<UnitView> {
  const code = checkOtp(otp);
  const { who, unit, facts } = await start(ctx, actor, 'renew');
  const invoicer = await ctx.invoicers.invoicerFor(who.storeId, 'settle');
  if (invoicer === undefined) throw new AppError('conflict', 'einvoice.app_not_ready');
  const made = invoicer.makeCsr({ environment: unit.environment, unitId: unit.id, taxNumber: facts.taxNumber, organization: facts.sellerNameEn !== '' ? facts.sellerNameEn : facts.sellerNameAr, identity: unit });
  const result = await invoicer.renew({ environment: unit.environment, csr: made.csr, otp: code });
  if (!result.ok) return failed(ctx, who.storeId, 'renew', result);
  // The new key and its certificate are written together with the unit's row held, so a document is never signed with one and the other's certificate.
  await ctx.repository.inStore(who.storeId, async (tx) => {
    await tx.unit(true);
    await ctx.apps(who).keep(who, { private_key: made.privateKeyPem, csid: result.value.token, csid_secret: result.value.secret });
    await tx.markStep({ failedStep: null, failure: null }, ctx.clock.now());
  });
  return done(ctx, who.storeId);
}
