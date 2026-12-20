// Small readers the starter tests share: a theme's settings file and settings schema as typed values.
import { z } from 'zod';

const Data = z.looseObject({ current: z.record(z.string(), z.unknown()) });
const Schema = z.array(z.looseObject({ settings: z.array(z.looseObject({ id: z.string().optional(), options: z.array(z.looseObject({ value: z.string() })).optional() })) }));

/** `current` of `config/settings_data.json`. */
export function currentSettings(files: Readonly<Record<string, string>>): Record<string, unknown> {
  return Data.parse(JSON.parse(files['config/settings_data.json'] ?? '{}')).current;
}

/** The option values of a `select` setting in `config/settings_schema.json`. */
export function selectOptions(files: Readonly<Record<string, string>>, settingId: string): string[] {
  const groups = Schema.parse(JSON.parse(files['config/settings_schema.json'] ?? '[]'));
  return (groups.flatMap((g) => g.settings).find((s) => s.id === settingId)?.options ?? []).map((o) => o.value);
}
