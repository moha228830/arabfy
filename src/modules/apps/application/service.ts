// The apps service: the merchant's steps, the one entry for notifications and the worker's pass, on one context.
// main.ts builds it with Postgres, the apps of src/apps and the kinds' adapters.
import type { AppsDeps } from './context.ts';
import { contextOf } from './context.ts';
import { answerChallenge, receiveInbound, runDueInbound, type InboundInput } from './inbound.ts';
import { configureApp, enableApp, getApp, installApp, listApps, pauseApp, removeApp, resolveApp, resolveGateway, resumeApp } from './lifecycle.ts';
import type { Actor } from '../../../kernel/actor.ts';

export function createAppsService(deps: AppsDeps) {
  const ctx = contextOf(deps);
  return {
    list: (actor: Actor | undefined) => listApps(ctx, actor),
    get: (actor: Actor | undefined, appId: string) => getApp(ctx, actor, appId),
    install: (actor: Actor | undefined, appId: string) => installApp(ctx, actor, appId),
    configure: (actor: Actor | undefined, appId: string, fields: Readonly<Record<string, string>>) => configureApp(ctx, actor, appId, fields),
    /** For an app's own onboarding: seals the keys the app made (its `managed` fields), which the settings route refuses. */
    keep: (actor: Actor | undefined, appId: string, fields: Readonly<Record<string, string>>) => configureApp(ctx, actor, appId, fields, true),
    enable: (actor: Actor | undefined, appId: string) => enableApp(ctx, actor, appId),
    pause: (actor: Actor | undefined, appId: string) => pauseApp(ctx, actor, appId),
    resume: (actor: Actor | undefined, appId: string) => resumeApp(ctx, actor, appId),
    remove: (actor: Actor | undefined, appId: string) => removeApp(ctx, actor, appId),
    /** For the provider's server: a notification, raw, as it arrived. Answers after writing it; the work is the worker's. */
    receive: (input: InboundInput) => receiveInbound(ctx, input),
    /** For a provider that checks the address with a GET: the text to answer. */
    challenge: (storeId: string, appId: string, query: Readonly<Record<string, string>>) => answerChallenge(ctx, storeId, appId, query),
    /** For the worker. */
    runDue: (limit?: number) => runDueInbound(ctx, limit),
    /** For payments: the gateway a store has for a method, and what it is given to work. */
    resolveGateway: (storeId: string, method: 'card', purpose: 'new' | 'settle') => resolveGateway(ctx, storeId, method, purpose),
    /** For orders: a store's carrier app by its id, and what it is given to work. */
    resolveApp: (storeId: string, appId: string, purpose: 'new' | 'settle' | 'setup') => resolveApp(ctx, storeId, appId, purpose),
  };
}

export type AppsService = ReturnType<typeof createAppsService>;
