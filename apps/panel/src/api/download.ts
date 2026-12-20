// The panel's authenticated download: a path fetched with the session, handed back as the file's text and
// the name the server gave it. The text keeps its byte order mark (a decoder that strips it would make the
// saved CSV open as garbage in Excel), and a refusal is read as the server's own words, like every call.
import './zod-setup.ts';
import { z } from 'zod';
import { ApiError } from './http.ts';
import type { Download } from './plan-api.ts';
import type { Lang } from '../lib/lang.ts';

export interface DownloadDeps {
  readonly fetch: typeof fetch;
  readonly token: () => string | undefined;
  readonly language: () => Lang;
}

const Problem = z.object({ code: z.string(), message: z.string() });
const NAME = /filename="?([^";]+)"?/iu;

export function createDownload(deps: DownloadDeps): Download {
  return async (path) => {
    const token = deps.token();
    const headers: Record<string, string> = { 'accept-language': deps.language() };
    if (token !== undefined) headers['authorization'] = `Bearer ${token}`;
    let response: Response;
    try {
      response = await deps.fetch(path, { method: 'GET', headers });
    } catch {
      throw new ApiError(0, 'network', '');
    }
    if (!response.ok) {
      const problem = Problem.safeParse(await response.json().catch(() => undefined));
      throw problem.success ? new ApiError(response.status, problem.data.code, problem.data.message) : new ApiError(response.status, 'bad_response', '');
    }
    const bytes = await response.arrayBuffer();
    const filename = NAME.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? 'export.csv';
    return { filename, text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) };
  };
}
