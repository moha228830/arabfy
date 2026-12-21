// The store policy use cases (spec 14): the merchant reads and fills the three
// policies of the store; the storefront asks for the page of one. A policy the
// merchant has not touched is the template made from the store's profile.
import { refuseAi, requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import {
  checkBody,
  shopperTexts,
  STORE_POLICY_KINDS,
  storePolicyText,
  templateFor,
  type PolicyLanguage,
  type PolicyProfile,
  type StorePolicyText,
  type StorePolicyKind,
} from '../domain/store-policies.ts';
import type { PoliciesRepository, PoliciesTransaction, PolicyRecord, StoreDirectory } from './ports.ts';

export interface StorePolicyView {
  readonly kind: StorePolicyKind;
  readonly bodyAr: string;
  readonly bodyEn: string;
  /** False while the text is still the template made from the profile. */
  readonly customised: boolean;
  readonly updatedAt: Date | null;
}

export interface PolicyInput {
  readonly bodyAr?: string | undefined;
  readonly bodyEn?: string | undefined;
}

export interface StorePoliciesService {
  list(actor: Actor | undefined): Promise<readonly StorePolicyView[]>;
  get(actor: Actor | undefined, kind: StorePolicyKind): Promise<StorePolicyView>;
  update(actor: Actor | undefined, kind: StorePolicyKind, input: PolicyInput): Promise<StorePolicyView>;
  /** What a shopper reads of one policy of a store the storefront already shows: the language asked for, else the other; undefined when it has no text. The theme draws it. */
  textFor(storeId: string, kind: StorePolicyKind, wanted: PolicyLanguage): Promise<StorePolicyText | undefined>;
}

export interface StorePoliciesDeps {
  readonly repository: PoliciesRepository;
  readonly stores: StoreDirectory;
  readonly clock?: Clock;
}

const NO_PROFILE: PolicyProfile = { nameAr: '', nameEn: '', email: null, phone: null, whatsapp: null, primaryLocale: 'ar' };

function guard(actor: Actor | undefined, scope: Scope): Actor {
  if (actor !== undefined) refuseAi(actor);
  return requireScope(actor, actor?.storeId ?? '', scope);
}

function viewOf(kind: StorePolicyKind, saved: PolicyRecord | undefined, profile: PolicyProfile): StorePolicyView {
  if (saved === undefined) return { kind, ...templateFor(kind, profile), customised: false, updatedAt: null };
  return { kind, bodyAr: saved.bodyAr, bodyEn: saved.bodyEn, customised: true, updatedAt: saved.updatedAt };
}

async function profileOf(tx: PoliciesTransaction): Promise<PolicyProfile> {
  return (await tx.profile()) ?? NO_PROFILE;
}

export function createStorePolicies(deps: StorePoliciesDeps): StorePoliciesService {
  const clock = deps.clock ?? systemClock;
  return {
    async list(actor) {
      const who = guard(actor, 'read_settings');
      return deps.repository.inStore(who.storeId, async (tx) => {
        const [saved, profile] = [await tx.policies(), await profileOf(tx)];
        return STORE_POLICY_KINDS.map((kind) => viewOf(kind, saved.find((p) => p.kind === kind), profile));
      });
    },

    async get(actor, kind) {
      const who = guard(actor, 'read_settings');
      return deps.repository.inStore(who.storeId, async (tx) => viewOf(kind, await tx.policy(kind), await profileOf(tx)));
    },

    async update(actor, kind, input) {
      const who = guard(actor, 'write_settings');
      if (input.bodyAr !== undefined) checkBody(input.bodyAr);
      if (input.bodyEn !== undefined) checkBody(input.bodyEn);
      return deps.repository.inStore(who.storeId, async (tx) => {
        const current = viewOf(kind, await tx.policy(kind), await profileOf(tx));
        const next = { bodyAr: input.bodyAr ?? current.bodyAr, bodyEn: input.bodyEn ?? current.bodyEn };
        const at = clock.now();
        await tx.save(kind, next.bodyAr, next.bodyEn, at, who.kind === 'owner' || who.kind === 'staff' ? who.id : undefined);
        return { kind, ...next, customised: true, updatedAt: at };
      });
    },

    async textFor(storeId, kind, wanted) {
      return deps.repository.inStore(storeId, async (tx) => {
        const profile = await profileOf(tx);
        const saved = await tx.policy(kind);
        const template = templateFor(kind, profile);
        const texts = saved === undefined ? template : shopperTexts(saved, template);
        return storePolicyText(kind, texts, wanted);
      });
    },
  };
}

