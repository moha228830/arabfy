// The conditions of a smart collection (spec 18.5), checked before they reach the database, whose own function
// (catalog_smart_matches, migration 0073) is what decides which products match. Pure.
import { AppError } from '../../../kernel/errors.ts';
import type { SmartConditions, SmartRule } from './model.ts';

export const MAX_RULES = 10;

const invalid = (): AppError => new AppError('invalid', 'catalog.conditions_invalid');

function text(value: unknown, max = 100): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) throw invalid();
  return value.trim();
}

function ruleOf(raw: unknown): SmartRule {
  if (typeof raw !== 'object' || raw === null) throw invalid();
  const get = (key: string): unknown => Reflect.get(raw, key);
  switch (get('field')) {
    case 'tag':
      return { field: 'tag', value: text(get('value'), 40) };
    case 'brand':
      return { field: 'brand', value: text(get('value')) };
    case 'price': {
      const op = get('op');
      const value = get('value');
      if ((op !== 'gte' && op !== 'lte') || typeof value !== 'string' || !/^\d{1,15}$/u.test(value)) throw invalid();
      return { field: 'price', op, value };
    }
    case 'in_stock': {
      const value = get('value');
      if (typeof value !== 'boolean') throw invalid();
      return { field: 'in_stock', value };
    }
    case 'custom': {
      const op = get('op') ?? 'eq';
      const value = get('value');
      const def = text(get('def'), 36);
      if ((op !== 'eq' && op !== 'gte' && op !== 'lte') || !/^[0-9a-f-]{36}$/u.test(def)) throw invalid();
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw invalid();
      return { field: 'custom', def, op, value };
    }
    default:
      throw invalid();
  }
}

/** The conditions as sent (any shape), or the refusal. */
export function checkConditions(raw: unknown): SmartConditions {
  if (typeof raw !== 'object' || raw === null) throw invalid();
  const match = Reflect.get(raw, 'match');
  const rules: unknown = Reflect.get(raw, 'rules');
  if ((match !== 'all' && match !== 'any') || !Array.isArray(rules) || rules.length === 0 || rules.length > MAX_RULES) throw invalid();
  return { match, rules: rules.map(ruleOf) };
}
