// The panel's calls for the store customizer (spec 13.4): read the editor, upload a picture, open a preview,
// save the edit as a draft, publish and discard it, read what publishing changes and the history, and restore from it. Every call carries the version it started from.
import './zod-setup.ts';
import type { Http } from './http.ts';
import type { ThemeEdit } from '../lib/customize-state.ts';
import { Changes, EditorState, History, PreviewAddress, Published, Saved, Staged } from './theme-editor-schemas.ts';

const editor = (storeId: string): string => `/v1/stores/${encodeURIComponent(storeId)}/theme-editor`;

export function createThemeEditorApi(http: Http) {
  return {
    get: (storeId: string) => http.json('GET', editor(storeId), { schema: EditorState }),
    upload: (storeId: string, file: { readonly bytes: Uint8Array<ArrayBuffer>; readonly filename: string; readonly contentType: string }) =>
      http.upload(`${editor(storeId)}/uploads`, { ...file, schema: Staged }),
    preview: (storeId: string, versionId: string) => http.json('POST', `${editor(storeId)}/preview`, { body: { versionId }, schema: PreviewAddress }),
    save: (storeId: string, body: { readonly base: string; readonly edit: ThemeEdit }) => http.json('PUT', `${editor(storeId)}/draft`, { body, schema: Saved }),
    /** `approve`: the AI's draft products (ids) and pages (handles) the merchant chose to publish with the design. */
    publish: (storeId: string, versionId: string, approve?: { readonly products: readonly string[]; readonly pages: readonly string[] }) =>
      http.json('POST', `${editor(storeId)}/publish`, { body: approve === undefined ? { versionId } : { versionId, approve }, schema: Published }),
    history: (storeId: string) => http.json('GET', `${editor(storeId)}/history`, { schema: History }),
    /** A new working draft copied from an old version, on top of `base`. It never publishes. */
    restore: (storeId: string, body: { readonly versionId: string; readonly base: string }) => http.json('POST', `${editor(storeId)}/restore`, { body, schema: Saved }),
    changes: (storeId: string) => http.json('GET', `${editor(storeId)}/changes`, { schema: Changes }),
    discard: (storeId: string) => http.empty('DELETE', `${editor(storeId)}/draft`),
  };
}
