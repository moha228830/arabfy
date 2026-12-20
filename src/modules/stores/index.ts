// The stores module's public surface (spec 5.2): its use cases and the shapes
// they take and return. Postgres lives in infra/ and is built in the
// composition root.
export { createStoresService } from './application/service.ts';
export type { ProfileInput } from './application/profile.ts';
export type { StoresService } from './application/service.ts';
export type { StoresDeps } from './application/context.ts';
export type { CreateStoreInput } from './application/create-store.ts';
export type { StorefrontVisibility } from './application/visibility.ts';
export type { AccountEmailStatus, StoreRepository } from './application/ports.ts';

export { canMoveStore, isPubliclyVisible, LIFECYCLE_TRANSITIONS, STORE_STATUSES } from './domain/lifecycle.ts';
export type { LifecycleCaller, StoreStatus } from './domain/lifecycle.ts';
export type { Member, MemberRole, StoreLocale, StoreRole, StoreSummary } from './domain/store.ts';
