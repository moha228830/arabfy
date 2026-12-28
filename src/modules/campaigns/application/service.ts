// The campaign use cases of the merchant (scopes `read_marketing` / `write_marketing`) and the public unsubscribe (spec 18.15).
import { requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { newId } from '../../../kernel/ids.ts';
import { cleanContent, type Language } from '../domain/campaign.ts';
import { mailFor, type Addresses } from './compose-mail.ts';
import type { Campaign, CampaignMail, CampaignMailer, CampaignResults, CampaignStore, CampaignsRepository, CampaignsTx } from './ports.ts';

export interface CampaignsDeps {
  readonly repository: CampaignsRepository;
  readonly mailer: CampaignMailer;
  readonly addresses: Addresses;
  /** The e-mail of the person signed in: the only address a test may go to. */
  emailOf(actor: Actor): Promise<string | undefined>;
  readonly clock?: Clock | undefined;
}

export interface CampaignInput {
  readonly name: string;
  readonly segmentId?: string | null | undefined;
  readonly content: unknown;
}

export interface CampaignsService {
  list(actor: Actor | undefined): Promise<readonly Campaign[]>;
  get(actor: Actor | undefined, id: string): Promise<{ readonly campaign: Campaign; readonly results: CampaignResults; readonly audience: number }>;
  create(actor: Actor | undefined, input: CampaignInput): Promise<{ readonly id: string }>;
  update(actor: Actor | undefined, id: string, input: CampaignInput): Promise<void>;
  remove(actor: Actor | undefined, id: string): Promise<void>;
  preview(actor: Actor | undefined, id: string, language: Language): Promise<{ readonly subject: string; readonly html: string; readonly text: string }>;
  testSend(actor: Actor | undefined, id: string, language: Language): Promise<{ readonly to: string }>;
  /** Now, or at a time to come. The job does the sending. */
  schedule(actor: Actor | undefined, id: string, at: Date | undefined): Promise<void>;
  pause(actor: Actor | undefined, id: string): Promise<void>;
  resume(actor: Actor | undefined, id: string): Promise<void>;
  /** The public unsubscribe of a link: false for a token nobody has. */
  unsubscribe(subdomain: string, token: string): Promise<CampaignStore | undefined>;
  storeOf(subdomain: string): Promise<CampaignStore | undefined>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const TOKEN = /^[A-Za-z0-9_-]{32}$/u;
/** A test link unsubscribes nobody. */
const TEST_TOKEN = 'test';

const notFound = (): AppError => new AppError('not_found', 'campaigns.not_found');
const wrongState = (): AppError => new AppError('conflict', 'campaigns.wrong_state');

export function createCampaignsService(deps: CampaignsDeps): CampaignsService {
  const { repository } = deps;
  const clock = deps.clock ?? systemClock;

  function asActor<T>(actor: Actor | undefined, scope: Scope, fn: (tx: CampaignsTx, storeId: string, at: Date) => Promise<T>): Promise<T> {
    const checked = requireScope(actor, actor?.storeId ?? '', scope);
    return repository.inStore(checked.storeId, (tx) => fn(tx, checked.storeId, clock.now()));
  }

  async function found(tx: CampaignsTx, id: string): Promise<Campaign> {
    const campaign = UUID.test(id) ? await tx.find(id) : undefined;
    if (campaign === undefined) throw notFound();
    return campaign;
  }

  async function clean(tx: CampaignsTx, input: CampaignInput): Promise<{ readonly name: string; readonly segmentId: string | null; readonly content: ReturnType<typeof cleanContent> }> {
    const name = input.name.trim();
    if (name === '' || name.length > 120) throw new AppError('invalid', 'campaigns.name_invalid');
    const segmentId = input.segmentId ?? null;
    if (segmentId !== null && (!UUID.test(segmentId) || !(await tx.segmentExists(segmentId)))) throw new AppError('invalid', 'campaigns.segment_invalid');
    return { name, segmentId, content: cleanContent(input.content) };
  }

  const move = (actor: Actor | undefined, id: string, from: readonly Campaign['status'][], to: Campaign['status'], scheduledAt?: Date): Promise<void> =>
    asActor(actor, 'write_marketing', async (tx, _store, at) => {
      await found(tx, id);
      if (!(await tx.move(id, from, to, { at, scheduledAt }))) throw wrongState();
    });

  async function draft(actor: Actor | undefined, scope: Scope, id: string, language: Language, to: string): Promise<CampaignMail> {
    const checked = requireScope(actor, actor?.storeId ?? '', scope);
    const store = await repository.storeById(checked.storeId);
    if (store === undefined) throw notFound();
    return repository.inStore(checked.storeId, async (tx) => {
      const campaign = await found(tx, id);
      return mailFor(tx, { store, campaignId: campaign.id, content: campaign.content, language, token: TEST_TOKEN, to, addresses: deps.addresses });
    });
  }

  return {
    list: (actor) => asActor(actor, 'read_marketing', (tx) => tx.list()),
    get: (actor, id) =>
      asActor(actor, 'read_marketing', async (tx) => {
        const campaign = await found(tx, id);
        return { campaign, results: await tx.results(campaign.id), audience: await tx.audienceSize(campaign.segmentId) };
      }),
    create: (actor, input) =>
      asActor(actor, 'write_marketing', async (tx, _store, at) => {
        const id = newId();
        await tx.insert({ id, ...(await clean(tx, input)), at });
        return { id };
      }),
    update: (actor, id, input) =>
      asActor(actor, 'write_marketing', async (tx, _store, at) => {
        await found(tx, id);
        if (!(await tx.update(id, { ...(await clean(tx, input)), at }))) throw wrongState();
      }),
    remove: (actor, id) =>
      asActor(actor, 'write_marketing', async (tx) => {
        await found(tx, id);
        if (!(await tx.remove(id))) throw wrongState();
      }),
    async preview(actor, id, language) {
      const mail = await draft(actor, 'read_marketing', id, language, '');
      return { subject: mail.subject, html: mail.html, text: mail.text };
    },
    async testSend(actor, id, language) {
      const to = actor === undefined ? undefined : await deps.emailOf(actor);
      if (to === undefined) throw new AppError('invalid', 'campaigns.no_own_address');
      await deps.mailer.send(await draft(actor, 'write_marketing', id, language, to));
      return { to };
    },
    schedule: (actor, id, at) => move(actor, id, ['draft', 'scheduled'], 'scheduled', at ?? clock.now()),
    pause: (actor, id) => move(actor, id, ['sending', 'scheduled'], 'paused'),
    // One paused before it started goes back to waiting: its recipients are not listed yet.
    resume: (actor, id) =>
      asActor(actor, 'write_marketing', async (tx, _store, at) => {
        const campaign = await found(tx, id);
        if (!(await tx.move(id, ['paused'], campaign.startedAt === null ? 'scheduled' : 'sending', { at }))) throw wrongState();
      }),
    storeOf: (subdomain) => repository.storeOf(subdomain),
    async unsubscribe(subdomain, token) {
      const store = await repository.storeOf(subdomain);
      if (store === undefined || !TOKEN.test(token)) return undefined;
      return (await repository.inStore(store.id, (tx) => tx.unsubscribe(token, clock.now()))) ? store : undefined;
    },
  };
}
