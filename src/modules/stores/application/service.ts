// The stores module's public use cases, wired to one repository and one clock.
// The edge, the worker and the other modules call these and nothing deeper.
import type { Actor, Principal } from '../../../kernel/actor.ts';
import type { StoreActorResolver } from '../../../kernel/http/auth.ts';
import type { Member, StoreProfile, StoreSummary } from '../domain/store.ts';
import { actorIn } from './actor-resolver.ts';
import { contextOf, type StoresDeps } from './context.ts';
import { createStore, type CreateStoreInput } from './create-store.ts';
import { approveStore, closeStore, deleteClosedStores, pauseStore, reopenStore, resumeStore, suspendStore, unsuspendStore } from './lifecycle.ts';
import { listMyStores } from './list-stores.ts';
import { changeGroups, inviteStaff, listMembers, removeMember } from './members.ts';
import { createRole, deleteRole, listRoles, updateRole, type RoleInput } from './roles.ts';
import type { Role } from '../domain/roles.ts';
import { changeSubdomain, renameStore, starStore, updateProfile, type ProfileInput } from './profile.ts';
import { getProfile, saveProfile, type SaveProfileInput } from './store-settings.ts';
import { storefrontVisibility, type StorefrontVisibility } from './visibility.ts';

export interface StoresService extends StoreActorResolver {
  createStore(principal: Principal, input: CreateStoreInput): Promise<StoreSummary>;
  listMyStores(principal: Principal): Promise<readonly StoreSummary[]>;
  // The owner's.
  renameStore(actor: Actor, input: { readonly name: string }): Promise<StoreSummary>;
  /** The names the storefront shows in each language and its WhatsApp number. */
  updateProfile(actor: Actor, input: ProfileInput): Promise<void>;
  /** What the general settings screen shows (spec 13.4): the settings group's right to read. */
  getProfile(actor: Actor | undefined): Promise<StoreProfile>;
  /** The general settings in one save: names, descriptions, languages and logo (the settings group's right to write). */
  saveProfile(actor: Actor | undefined, input: SaveProfileInput): Promise<void>;
  starStore(actor: Actor, input: { readonly starred: boolean }): Promise<StoreSummary>;
  /** The owner pauses the store for a while (visitors read «closed for now», checkout is refused), or resumes it. Not a close: nothing is deleted later. */
  pauseStore(actor: Actor): Promise<StoreSummary>;
  resumeStore(actor: Actor): Promise<StoreSummary>;
  changeSubdomain(actor: Actor, input: { readonly subdomain: string }): Promise<StoreSummary>;
  closeStore(actor: Actor): Promise<StoreSummary>;
  reopenStore(actor: Actor): Promise<StoreSummary>;
  listMembers(actor: Actor): Promise<readonly Member[]>;
  inviteStaff(actor: Actor, input: { readonly accountId: string; readonly groups: readonly string[]; readonly roleIds?: readonly string[] | undefined }): Promise<Member>;
  changeGroups(actor: Actor, input: { readonly accountId: string; readonly groups: readonly string[]; readonly roleIds?: readonly string[] | undefined }): Promise<Member>;
  // The owner's roles of their own (spec 18.13).
  listRoles(actor: Actor): Promise<readonly Role[]>;
  createRole(actor: Actor, input: RoleInput): Promise<Role>;
  updateRole(actor: Actor, input: RoleInput & { readonly roleId: string }): Promise<Role>;
  deleteRole(actor: Actor, input: { readonly roleId: string }): Promise<void>;
  removeMember(actor: Actor, input: { readonly accountId: string }): Promise<void>;
  // The platform admin's.
  approveStore(actor: Actor): Promise<StoreSummary>;
  suspendStore(actor: Actor, input: { readonly reason: string }): Promise<StoreSummary>;
  unsuspendStore(actor: Actor): Promise<StoreSummary>;
  // The worker's: ids of the stores deleted.
  deleteClosedStores(now: Date): Promise<readonly string[]>;
  // The storefront edge's (SEC-11).
  storefrontVisibility(storeId: string): Promise<StorefrontVisibility | undefined>;
}

export function createStoresService(deps: StoresDeps): StoresService {
  const ctx = contextOf(deps);
  return {
    actorIn: (principal, storeId) => actorIn(ctx, principal, storeId),
    createStore: (principal, input) => createStore(ctx, principal, input),
    listMyStores: (principal) => listMyStores(ctx, principal),
    renameStore: (actor, input) => renameStore(ctx, actor, input),
    updateProfile: (actor, input) => updateProfile(ctx, actor, input),
    getProfile: (actor) => getProfile(ctx, actor),
    saveProfile: (actor, input) => saveProfile(ctx, actor, input),
    starStore: (actor, input) => starStore(ctx, actor, input),
    pauseStore: (actor) => pauseStore(ctx, actor),
    resumeStore: (actor) => resumeStore(ctx, actor),
    changeSubdomain: (actor, input) => changeSubdomain(ctx, actor, input),
    closeStore: (actor) => closeStore(ctx, actor),
    reopenStore: (actor) => reopenStore(ctx, actor),
    listMembers: (actor) => listMembers(ctx, actor),
    inviteStaff: (actor, input) => inviteStaff(ctx, actor, input),
    changeGroups: (actor, input) => changeGroups(ctx, actor, input),
    removeMember: (actor, input) => removeMember(ctx, actor, input),
    listRoles: (actor) => listRoles(ctx, actor),
    createRole: (actor, input) => createRole(ctx, actor, input),
    updateRole: (actor, input) => updateRole(ctx, actor, input),
    deleteRole: (actor, input) => deleteRole(ctx, actor, input),
    approveStore: (actor) => approveStore(ctx, actor),
    suspendStore: (actor, input) => suspendStore(ctx, actor, input),
    unsuspendStore: (actor) => unsuspendStore(ctx, actor),
    deleteClosedStores: (now) => deleteClosedStores(ctx, now),
    storefrontVisibility: (storeId) => storefrontVisibility(ctx, storeId),
  };
}
