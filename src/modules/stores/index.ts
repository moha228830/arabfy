// The stores module's public surface (spec 5.2): its use cases and the shapes
// they take and return. Postgres lives in infra/ and is built in the
// composition root.
export { createStoresService } from './application/service.ts';
export type { ProfileInput } from './application/profile.ts';
export type { SaveProfileInput } from './application/store-settings.ts';
export type { StoresService } from './application/service.ts';
export type { StoresDeps } from './application/context.ts';
export type { CreateStoreInput } from './application/create-store.ts';
export type { StorefrontVisibility } from './application/visibility.ts';
export type { AccountEmailStatus, StoreRepository } from './application/ports.ts';

export { canMoveStore, isPubliclyVisible, LIFECYCLE_TRANSITIONS, STORE_STATUSES } from './domain/lifecycle.ts';
export type { LifecycleCaller, StoreStatus } from './domain/lifecycle.ts';
export type { Member, MemberRole, StoreLocale, StoreProfile, StoreRole, StoreSummary } from './domain/store.ts';

// Staff invitations by e-mail (spec 3).
export { createStaffService } from './application/staff.ts';
export type { StaffDeps, StaffService } from './application/staff.ts';
export type { AccountDirectory, InviteLinks, InviteMail, InviteMailer, InviteRepository } from './application/invite-ports.ts';
export type { InviteCreated, InvitePreview, InviteView, Team, TeamMember } from './domain/invite.ts';

// Roles of the merchant's own and the store's sign-in rule (spec 18.13).
export { MAX_ROLES, ROLE_NAME_MAX } from './domain/roles.ts';
export type { Role } from './domain/roles.ts';
export type { RoleInput } from './application/roles.ts';
export type { AccountMfaStatus } from './application/role-ports.ts';
