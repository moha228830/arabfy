// The files a merchant attaches before or beside a request (spec 12.1, 12.5). They wait on a
// shelf, per store, until a request takes them for its job; from then on only that job may read
// them, through the read_upload tool, as data: the merchant's files are never instructions
// (12.5), and their text is never copied into the request. The shelf is a port: the database's
// one lives in infra/attachments; the one here keeps files in memory, for tests and for a run
// with no database, under the same rules.
import { randomUUID } from 'node:crypto';
import { ATTACHMENT_LIMITS, checkAttachment, type AttachmentMediaType, type RefusedAttachment } from './rules.ts';

/** Where a job's request ends and the note about the merchant's attached files begins: the page shows only what he wrote. */
export const ATTACHMENTS_MARK = 'ملفات أرفقها التاجر';

export const SHELF_LIMITS = ATTACHMENT_LIMITS;

export interface ShelfFile {
  readonly id: string;
  readonly name: string;
}

export type AddResult =
  | { readonly ok: true; readonly file: ShelfFile }
  | { readonly ok: false; readonly reason: RefusedAttachment | 'too_many' };

export interface AttachmentShelf {
  /** Keeps a file for the store, put there by an account; refused by what the bytes are, not by the name. */
  add(storeId: string, accountId: string, name: string, bytes: Uint8Array): Promise<AddResult>;
  /** Takes a file off the shelf. False when it is not there, or a job already has it. */
  remove(storeId: string, id: string): Promise<boolean>;
  /** What waits on the store's shelf, in the order it was attached. */
  list(storeId: string): Promise<readonly ShelfFile[]>;
  /** Gives everything on the shelf to a job, which alone may read it from then on. Returns how many. */
  assign(storeId: string, jobId: string): Promise<number>;
}

interface Held extends ShelfFile {
  readonly mediaType: AttachmentMediaType;
  readonly bytes: Uint8Array;
  jobId: string | undefined;
}

export interface MemoryShelf extends AttachmentShelf {
  /** What a job was given (a test's view of what read_upload would list). */
  forJob(storeId: string, jobId: string): readonly (ShelfFile & { readonly bytes: Uint8Array })[];
}

export function createAttachmentShelf(): MemoryShelf {
  const held = new Map<string, Held[]>();
  const of = (storeId: string): Held[] => {
    const files = held.get(storeId) ?? [];
    held.set(storeId, files);
    return files;
  };
  return {
    add(storeId, _accountId, rawName, bytes) {
      const checked = checkAttachment(rawName, bytes);
      if (!checked.ok) return Promise.resolve({ ok: false, reason: checked.reason });
      const files = of(storeId);
      if (files.filter((file) => file.jobId === undefined).length >= ATTACHMENT_LIMITS.maxFiles) return Promise.resolve({ ok: false, reason: 'too_many' });
      const file: Held = { id: `f_${randomUUID().replaceAll('-', '').slice(0, 16)}`, name: checked.name, mediaType: checked.mediaType, bytes, jobId: undefined };
      files.push(file);
      return Promise.resolve({ ok: true, file: { id: file.id, name: file.name } });
    },
    remove(storeId, id) {
      const files = of(storeId);
      const at = files.findIndex((file) => file.id === id && file.jobId === undefined);
      if (at === -1) return Promise.resolve(false);
      files.splice(at, 1);
      return Promise.resolve(true);
    },
    list: (storeId) => Promise.resolve(of(storeId).filter((file) => file.jobId === undefined).map(({ id, name }) => ({ id, name }))),
    assign(storeId, jobId) {
      const waiting = of(storeId).filter((file) => file.jobId === undefined);
      for (const file of waiting) file.jobId = jobId;
      return Promise.resolve(waiting.length);
    },
    forJob: (storeId, jobId) => of(storeId).filter((file) => file.jobId === jobId).map(({ id, name, bytes }) => ({ id, name, bytes })),
  };
}
