// How the framework talks to a messaging app (spec 18.16): its inbound notifications are read and written once each by the one
// inbound entry, and applied later as FACTS about messages (delivered, confirmed, declined), which the base checks and decides on.
import type { AppManifest, AppRuntime, InboundMessage, KindAdapter, RawInbound } from '../modules/apps/index.ts';
import type { NotificationApp } from './types.ts';

export interface MessageFacts {
  /** The provider said what became of a message the store sent. */
  status(storeId: string, messageId: string, status: 'sent' | 'delivered' | 'read' | 'failed'): Promise<void>;
  /** The shopper answered the confirmation message. */
  reply(storeId: string, messageId: string, answer: 'confirmed' | 'declined'): Promise<void>;
}

function appOf(apps: readonly NotificationApp[], manifest: AppManifest): NotificationApp {
  const found = apps.find((a) => a.manifest.id === manifest.id);
  if (found === undefined) throw new Error(`no messaging app ${manifest.id}`);
  return found;
}

export function createNotificationsKind(apps: readonly NotificationApp[], facts: MessageFacts): KindAdapter {
  return {
    kind: 'notifications',
    verify: (manifest, runtime) => appOf(apps, manifest).verify(runtime),
    read: () => Promise.resolve(undefined),
    readMany: (manifest: AppManifest, runtime: AppRuntime, raw: RawInbound): Promise<readonly InboundMessage[]> => Promise.resolve().then(() => appOf(apps, manifest).read(runtime, raw)),
    challenge: (manifest, runtime, query) => appOf(apps, manifest).challenge(runtime, query),
    async apply(storeId, _manifest, payload) {
      const { type, messageId, status, answer } = payload;
      if (typeof messageId !== 'string') return;
      if (type === 'status' && (status === 'sent' || status === 'delivered' || status === 'read' || status === 'failed')) await facts.status(storeId, messageId, status);
      else if (type === 'reply' && (answer === 'confirmed' || answer === 'declined')) await facts.reply(storeId, messageId, answer);
    },
    hasOpenWork: () => Promise.resolve(false),
  };
}
