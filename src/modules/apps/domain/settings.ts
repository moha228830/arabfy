// What the merchant gave for an app's fields (spec 18.4, APP-4): split into the plain settings and the keys, checked
// against the manifest. Nothing here ever returns a key's text in an error: a refusal names the field, never the value.
import { AppError } from '../../../kernel/errors.ts';
import { patternOf, type AppField, type AppManifest } from './manifest.ts';

export interface SplitInput {
  readonly settings: Readonly<Record<string, string>>;
  readonly secrets: Readonly<Record<string, string>>;
}

/**
 * `given` holds the fields the merchant filled now. A field left out keeps what it had (so saving the form without
 * re-typing a key keeps the key); an empty text for an optional field clears it; an empty text for a required one is refused.
 */
export function splitInput(manifest: AppManifest, given: Readonly<Record<string, string>>, managed = false): SplitInput {
  const settings: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  for (const key of Object.keys(given)) {
    if (!manifest.fields.some((f) => f.key === key && (managed || f.managed !== true))) // The name is not echoed: a merchant who pastes a key into the wrong box would have it come back in the refusal.
    throw new AppError('invalid', 'apps.field_unknown');
  }
  for (const field of manifest.fields) {
    const value = given[field.key];
    if (value === undefined) continue;
    const text = value.trim();
    problemOf(field, text);
    (field.secret ? secrets : settings)[field.key] = text;
  }
  return { settings, secrets };
}

function problemOf(field: AppField, text: string): void {
  if (text === '') {
    if (field.required) throw new AppError('invalid', 'apps.field_required', { details: { field: field.key } });
    return;
  }
  if (text.length > field.maxLength) throw new AppError('invalid', 'apps.field_too_long', { details: { field: field.key } });
  if (field.pattern !== undefined && patternOf(field.pattern)?.test(text) !== true) throw new AppError('invalid', 'apps.field_invalid', { details: { field: field.key } });
}

/** The required fields still empty, by key, given what the store holds (settings) and which keys are set. */
export function missingFields(manifest: AppManifest, settings: Readonly<Record<string, string>>, keysSet: ReadonlySet<string>): readonly string[] {
  return manifest.fields.filter((f) => f.required && (f.secret ? !keysSet.has(f.key) : (settings[f.key] ?? '') === '')).map((f) => f.key);
}

/** What the panel may show of a key: the last four characters, and only for a key long enough that they give away little. */
export function hintOf(secret: string): string {
  return secret.length >= 16 ? secret.slice(-4) : '';
}
