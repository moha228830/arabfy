// Doubles for what the three ways in need besides the stores and identity fakes:
// the themes' starters, the media module, the service request store and the
// start operations. Every call is recorded (the privacy tests read the record),
// and the next call to one can be made to fail.
import { randomUUID } from 'node:crypto';
import type { Principal } from '../../src/kernel/actor.ts';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { createSharedCounter } from '../../src/kernel/fair-use.ts';
import type {
  NewUpload,
  ServiceRequestRow,
  StarterCatalog,
  StarterTheme,
  StartDeps,
  StartOperations,
  StoredUpload,
} from '../../src/modules/compat/application/start-ports.ts';
import type { ApplyStarterInput } from '../../src/modules/themes/index.ts';
import { NOW } from './fakes.ts';

export const FONTS = {
  ar: ['Tajawal', 'Cairo', 'Almarai', 'IBM Plex Sans Arabic', 'Readex Pro', 'El Messiri'],
  en: ['Inter', 'Poppins', 'Montserrat', 'Playfair Display', 'Tajawal'],
} as const;

export const THEMES: readonly StarterTheme[] = [
  {
    id: 'base',
    name: { ar: 'الأساس', en: 'Base' },
    description: { ar: 'متجر عام نظيف.', en: 'A clean general store.' },
    category: 'general',
    priceUnits: 0,
  },
  {
    id: 'maida',
    name: { ar: 'مائدة', en: 'Maida' },
    description: { ar: 'منيو بصور كبيرة.', en: 'A photo-led menu.' },
    category: 'restaurant',
    priceUnits: 0,
  },
  {
    id: 'tabaq',
    name: { ar: 'طبق', en: 'Tabaq' },
    description: { ar: 'واجهة حيّة.', en: 'A motion-led storefront.' },
    category: 'restaurant',
    priceUnits: 0,
  },
];

export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest of a picture')]);
export const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('a voice note')]);
export const logoDataUrl = (bytes: Buffer = PNG, type = 'png'): string => `data:image/${type};base64,${bytes.toString('base64')}`;

export interface StartFakes {
  readonly deps: StartDeps;
  readonly applied: ApplyStarterInput[];
  readonly uploaded: { actorStoreId: string; filename: string; contentType: string | undefined; size: number }[];
  readonly requestRows: ServiceRequestRow[];
  readonly uploads: Map<string, NewUpload>;
  readonly operations: Map<string, string>;
  /** Makes the next `applyStarter` answer a refusal, or throw. */
  failStarter(how: 'gate_failed' | 'confirm_required' | 'throw'): void;
  /** Makes the next media upload throw. */
  failMedia(error: Error): void;
  /** Makes the next `claim` find that another request already recorded this operation as `storeId`. */
  loseRace(storeId: string): void;
}

const stored = (upload: NewUpload): StoredUpload => ({ id: upload.id, mediaType: upload.mediaType });

export function createStartFakes(
  authenticator: { authenticate(token: string): Promise<Principal | undefined> },
  themes: readonly StarterTheme[] = THEMES,
): StartFakes {
  const applied: ApplyStarterInput[] = [];
  const uploaded: StartFakes['uploaded'] = [];
  const requestRows: ServiceRequestRow[] = [];
  const uploads = new Map<string, NewUpload>();
  const operations = new Map<string, string>();
  let starterFailure: 'gate_failed' | 'confirm_required' | 'throw' | undefined;
  let mediaFailure: Error | undefined;
  let race: string | undefined;

  const starters: StarterCatalog = {
    list: () => themes,
    applyStarter: (input) => {
      applied.push(input);
      const failure = starterFailure;
      starterFailure = undefined;
      if (failure === 'throw') return Promise.reject(new Error('renderer down'));
      if (failure === 'gate_failed' || failure === 'confirm_required') return Promise.resolve({ ok: false, reason: failure });
      if (!themes.some((theme) => theme.id === input.starterId)) return Promise.resolve({ ok: false, reason: 'unknown_starter' });
      return Promise.resolve({ ok: true, themeVersionId: randomUUID(), published: true });
    },
  };

  const operationStore: StartOperations = {
    claim: (accountId, operationId, storeId) => {
      const key = `${accountId}:${operationId}`;
      if (race !== undefined) {
        operations.set(key, race);
        race = undefined;
      }
      const standing = operations.get(key);
      if (standing !== undefined) return Promise.resolve(standing);
      operations.set(key, storeId);
      return Promise.resolve(storeId);
    },
    find: (accountId, operationId) => Promise.resolve(operations.get(`${accountId}:${operationId}`)),
  };

  const taken = (id: string): boolean => requestRows.some((row) => row.logo?.id === id || row.voice?.id === id);

  const deps: StartDeps = {
    starters,
    fonts: FONTS,
    media: {
      upload: (actor, storeId, input) => {
        uploaded.push({ actorStoreId: actor?.storeId ?? '', filename: input.filename, contentType: input.contentType, size: input.bytes.byteLength });
        const failure = mediaFailure;
        mediaFailure = undefined;
        if (failure !== undefined) return Promise.reject(failure);
        return Promise.resolve({
          created: true,
          media: { id: randomUUID(), kind: 'image', contentType: 'image/png', byteSize: input.bytes.byteLength, width: 1, height: 1, sha256: 'a'.repeat(64), storageKey: `${storeId}/x`, createdAt: NOW },
        });
      },
    },
    operations: operationStore,
    requests: {
      insert: (row) => {
        requestRows.push(row);
        return Promise.resolve();
      },
      findRepeat: (source, kind, phone, need, since) =>
        Promise.resolve(requestRows.find((row) => row.source === source && row.kind === kind && row.phone === phone && row.need === need && row.createdAt >= since)),
      listForAccount: (accountId) => Promise.resolve(requestRows.filter((row) => row.accountId === accountId).toReversed()),
      putUpload: (upload) => {
        uploads.set(upload.id, upload);
        return Promise.resolve();
      },
      findFreeUpload: (id, kind) => {
        const upload = uploads.get(id);
        return Promise.resolve(upload !== undefined && upload.kind === kind && !taken(id) ? stored(upload) : undefined);
      },
    },
    hits: createSharedCounter({ clock: createFixedClock(NOW) }),
    authenticator,
    sourceSalt: 'test-salt',
    newId: () => randomUUID(),
  };

  return {
    deps,
    applied,
    uploaded,
    requestRows,
    uploads,
    operations,
    failStarter: (how) => {
      starterFailure = how;
    },
    failMedia: (error) => {
      mediaFailure = error;
    },
    loseRace: (storeId) => {
      race = storeId;
    },
  };
}
