// The only file system liquidjs sees (spec §11.6): the theme's own files, in
// memory. `render` looks in snippets/ and nowhere else; a name that tries to
// leave that folder is refused, so no path on the disk is reachable.
import type { FS } from 'liquidjs';
import type { ThemeSource } from '../../domain/render-types.ts';
import { liquidAbort } from './errors.ts';

export const SNIPPET_DIR = 'snippets';
const SEGMENT = /^[\p{L}\p{N}_.-]+$/u;

export class ThemeFs implements FS {
  readonly sep = '/';
  private readonly files: ThemeSource;

  constructor(files: ThemeSource) {
    this.files = files;
  }

  exists(path: string): Promise<boolean> {
    return Promise.resolve(this.existsSync(path));
  }

  existsSync(path: string): boolean {
    return Object.hasOwn(this.files, path);
  }

  readFile(path: string): Promise<string> {
    return Promise.resolve(this.readFileSync(path));
  }

  readFileSync(path: string): string {
    const text = this.files[path];
    if (text === undefined || !Object.hasOwn(this.files, path)) throw new Error(`ENOENT: ${path}`);
    return text;
  }

  dirname(path: string): string {
    return path.split('/').slice(0, -1).join('/');
  }

  /** `dir` is always `snippets`; `file` is what the theme wrote after `render`. */
  resolve(dir: string, file: string, ext: string): string {
    const segments = file.split('/');
    const clean = segments.every((s) => s !== '.' && s !== '..' && SEGMENT.test(s));
    if (!clean || dir !== SNIPPET_DIR) {
      throw liquidAbort(`render: "${file}" is not a snippet name (only snippets/ is readable, no "..", no absolute path)`);
    }
    return `${dir}/${file}${file.endsWith(ext) ? '' : ext}`;
  }

  contains(root: string, path: string): Promise<boolean> {
    return Promise.resolve(this.containsSync(root, path));
  }

  containsSync(root: string, path: string): boolean {
    return path.startsWith(`${root}/`) && !path.includes('..');
  }
}
