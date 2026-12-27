// The activity module's public surface (spec 18.13): the store's audit log as the merchant reads it.
export { createActivityService } from './application/read.ts';
export type { ActivityDeps, ActivityFilterChoices, ActivityFilters, ActivityService } from './application/read.ts';
export type { ActivityQuery, ActivityReader, ActivityRow, ActorNames } from './application/ports.ts';
export { PAGE_SIZE, type ActivityEntry, type ActivityPage } from './domain/entry.ts';
export { actionsOf, describeAction, hasLabel } from './domain/describe.ts';
