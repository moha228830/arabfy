// Building the gate's problem records: a stable code, the file, and a message
// in both languages (the merchant reads one, the build engine reads both).
import type { GateProblem } from '../../domain/gate-types.ts';

export function problem(code: string, file: string | undefined, en: string, ar: string, line?: number): GateProblem {
  const where = line === undefined ? '' : ` (line ${String(line)})`;
  const whereAr = line === undefined ? '' : ` (السطر ${String(line)})`;
  const prefix = file === undefined ? '' : `${file}${where}: `;
  const prefixAr = file === undefined ? '' : `${file}${whereAr}: `;
  return { code, file, message: { en: `${prefix}${en}`, ar: `${prefixAr}${ar}` } };
}

/** A file's text size in bytes as it will be stored (UTF-8). */
export const byteLength = (text: string): number => Buffer.byteLength(text, 'utf8');

export const isLiquidPath = (path: string): boolean => path.endsWith('.liquid');
export const isJsonPath = (path: string): boolean => path.endsWith('.json');
export const extensionOf = (path: string): string => {
  const slash = path.lastIndexOf('/');
  const dot = path.lastIndexOf('.');
  return dot > slash ? path.slice(dot).toLowerCase() : '';
};
