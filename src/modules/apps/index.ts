// The apps module's public surface (spec 18.4): the manifest an app is, the life of an install, the use cases that move it,
// the one entry for notifications, and what an app is given to work. The apps themselves are in src/apps; Postgres is in infra/.
export { createAppsService } from './application/service.ts';
export type { AppsService } from './application/service.ts';
export type { AppsDeps } from './application/context.ts';
export type { AppView, AppsList, FieldView } from './application/lifecycle.ts';
export { MAX_AGE_MS, MAX_AHEAD_MS, MAX_ATTEMPTS } from './application/inbound.ts';
export type { InboundInput } from './application/inbound.ts';
export type {
  AppRuntime,
  AppVault,
  AppsRepository,
  AppsTx,
  AuditLine,
  AuditWho,
  ClaimedInbound,
  InboundMessage,
  InstallPatch,
  InstallRecord,
  KindAdapter,
  NewInbound,
  RawInbound,
  VerifyOutcome,
} from './application/ports.ts';
export { APP_KINDS, countryOfCurrency, isAppKind, manifestProblems, patternOf, secretName, servesCurrency } from './domain/manifest.ts';
export type { AppField, AppKind, AppManifest, Words } from './domain/manifest.ts';
export { APP_STATES, APP_STEPS, canReconfigure, finishesOldWork, stateAfter, takesNewWork } from './domain/lifecycle.ts';
export type { AppState, AppStep } from './domain/lifecycle.ts';
