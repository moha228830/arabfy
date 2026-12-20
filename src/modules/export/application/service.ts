// The export use case (spec 14, EXP-1, EXP-2): one CSV for the store the actor works in, with the right
// that reads the same data in the panel. The store is the actor's, never a parameter.
import { requireScope, type Actor } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { toCsv } from '../domain/csv.ts';
import { EXPORT_SCOPE, headersOf, parseExportKind, type ExportKind, type ExportLanguage } from '../domain/kinds.ts';
import type { ExportRepository } from './ports.ts';

export { EXPORT_KINDS, EXPORT_SCOPE } from '../domain/kinds.ts';

export interface ExportDeps {
  readonly repository: ExportRepository;
  readonly clock?: Clock;
}

export interface CsvFile {
  readonly filename: string;
  /** Starts with the byte order mark. */
  readonly body: string;
}

export interface ExportService {
  exportCsv(actor: Actor | undefined, kind: string, language?: ExportLanguage): Promise<CsvFile>;
}

export function createExportService(deps: ExportDeps): ExportService {
  const clock = deps.clock ?? systemClock;
  return {
    async exportCsv(actor, kind, language = 'ar') {
      const known: ExportKind | undefined = parseExportKind(kind);
      if (known === undefined) throw new AppError('invalid', 'export.kind_unknown');
      if (actor === undefined) throw new AppError('unauthenticated', 'actor.missing');
      requireScope(actor, actor.storeId, EXPORT_SCOPE[known]);
      const rows = await deps.repository.rows(actor.storeId, known);
      return { filename: `${known}-${clock.now().toISOString().slice(0, 10)}.csv`, body: toCsv(headersOf(known, language), rows) };
    },
  };
}
