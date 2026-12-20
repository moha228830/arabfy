// What the export use case needs from the outside, implemented in infra/postgres-export.ts.
import type { Cell } from '../domain/csv.ts';
import type { ExportKind } from '../domain/kinds.ts';

export interface ExportRepository {
  /** The rows of one file for ONE store, in the column order of domain/kinds.ts. */
  rows(storeId: string, kind: ExportKind): Promise<readonly (readonly Cell[])[]>;
}
