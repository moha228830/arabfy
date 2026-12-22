// Is a value one a setting may hold (spec 13.4)? The editor sends values, the theme's own schema says what
// each may be, and a value that does not fit is refused with the setting it was for, never fixed up silently.
import { LIMITS } from '../contract.ts';
import { isLocalizedText } from '../localized-text.ts';
import type { EditorSetting } from './schema.ts';

export const TEXT_MAX = 5000;
const COLOUR = /^#[0-9a-fA-F]{6}$/u;
const HANDLE = /^[A-Za-z0-9_-]{0,100}$/u;
const SAFE_URL = /^(\/(?!\/)|#|https?:\/\/|mailto:|tel:)/iu;
const ASSET_SRC = /^\/(?!\/)[^\\\s]{1,500}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type ImageValueKind = 'empty' | 'src' | 'asset';

/** What an image value is: empty, a path already on the platform, or an upload to be placed in the new version. */
export function imageKind(value: unknown): ImageValueKind | undefined {
  if (value === '' || value === null) return 'empty';
  if (!isRecord(value)) return undefined;
  const extra = [value['alt'], value['width'], value['height']];
  if (typeof value['alt'] === 'string' && value['alt'].length > 300) return undefined;
  if (extra.slice(1).some((n) => n !== undefined && !(typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 20_000))) return undefined;
  if (value['alt'] !== undefined && typeof value['alt'] !== 'string') return undefined;
  if (typeof value['asset'] === 'string' && value['src'] === undefined) return /^assets\/[a-z0-9][a-z0-9.-]{0,120}$/u.test(value['asset']) ? 'asset' : undefined;
  if (typeof value['src'] === 'string' && value['asset'] === undefined) return ASSET_SRC.test(value['src']) && !value['src'].includes('..') ? 'src' : undefined;
  return undefined;
}

/** True when `value` fits the setting. Images are judged by `imageKind`; the caller checks an upload was staged. */
export function fits(setting: EditorSetting, value: unknown): boolean {
  switch (setting.type) {
    case 'text':
    case 'textarea':
    case 'richtext':
      // One string for both languages, or one per language (spec 11.4.1); each is held to the same length.
      return typeof value === 'string' ? value.length <= TEXT_MAX : isLocalizedText(value) && Object.values(value).every((text) => text.length <= TEXT_MAX);
    case 'url':
      return typeof value === 'string' && value.length <= 2000 && (value === '' || SAFE_URL.test(value));
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e9;
    case 'range':
      return typeof value === 'number' && Number.isFinite(value) && (setting.min === undefined || value >= setting.min) && (setting.max === undefined || value <= setting.max);
    case 'checkbox':
      return typeof value === 'boolean';
    case 'select':
      return typeof value === 'string' && (setting.options ?? []).some((option) => option.value === value);
    case 'color':
      return typeof value === 'string' && (value === '' || COLOUR.test(value));
    case 'product':
    case 'collection':
    case 'content_type':
      return typeof value === 'string' && HANDLE.test(value);
    case 'image_picker':
    default:
      return imageKind(value) !== undefined;
  }
}

export const FILE_LIMIT = LIMITS.textFileBytes;
