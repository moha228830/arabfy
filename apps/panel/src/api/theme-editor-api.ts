// The panel's calls for the store customizer (spec 13.4): read the editor, upload a picture, open a preview,
// save the edit as a draft, publish and discard it. Every call carries the version it started from.
import './zod-setup.ts';
import type { Http } from './http.ts';
import type { ThemeEdit } from '../lib/customize-state.ts';
import { EditorState, PreviewAddress, Published, Saved, Staged } from './theme-editor-schemas.ts';

const editor = (storeId: string): string => `/v1/stores/${encodeURIComponent(storeId)}/theme-editor`;

export function createThemeEditorApi(http: Http) {
  return {
    get: (storeId: string) => http.json('GET', editor(storeId), { schema: EditorState }),
    upload: (storeId: string, file: { readonly bytes: Uint8Array<ArrayBuffer>; readonly filename: string; readonly contentType: string }) =>
      http.upload(`${editor(storeId)}/uploads`, { ...file, schema: Staged }),
    preview: (storeId: string, versionId: string) => http.json('POST', `${editor(storeId)}/preview`, { body: { versionId }, schema: PreviewAddress }),
    save: (storeId: string, body: { readonly base: string; readonly edit: ThemeEdit }) => http.json('PUT', `${editor(storeId)}/draft`, { body, schema: Saved }),
    publish: (storeId: string, versionId: string) => http.json('POST', `${editor(storeId)}/publish`, { body: { versionId }, schema: Published }),
    discard: (storeId: string) => http.empty('DELETE', `${editor(storeId)}/draft`),
  };
}
