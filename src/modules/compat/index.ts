// The compatibility module's public surface: the types of what it is given. Its
// routes are in http/routes.ts (`compatRoutes`, `merchantPage`), which the
// composition root imports directly, as it does for the storefront's: a module's
// index may not reach its own http layer (spec 5.3).
export type { OpenPlanUpgradeRequest, PlanUpgradeRequest } from './application/upgrade-request-port.ts';
export type { CompatDeps, CompatIdentity, CompatStores } from './application/deps.ts';
export { UNAVAILABLE } from './application/unavailable.ts';
export type { Unavailable, Why } from './application/unavailable.ts';
export type { CompatPreviewLinks, CompatStudio, CompatVersions, ModelTier, PublishOutcome, RevertOutcome, TierChoices, VersionRow } from './application/studio-port.ts';
