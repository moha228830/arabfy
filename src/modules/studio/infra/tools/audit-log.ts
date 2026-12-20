// The tool door's audit lines (spec 12.5, 15.1) on the platform's audit log: every
// call a job makes, done or refused, is a line in the store's own audit trail with
// the job as the actor (`ai_job`, the job's id), the tool as the action, and the
// outcome. A line holds ids and a status, never a body, a prompt or a file. A call
// nobody can attribute (no valid token) names no job and no store, so there is no
// trail to write it to: the door's own log has it.
import type { AuditLog } from '../../../../kernel/http/audit.ts';
import type { ToolAudit, ToolAuditEntry } from '../../application/tools/index.ts';

export interface ToolAuditLog {
  readonly audit: ToolAudit;
  /** Resolves when every line written so far has reached the log (or failed, which was reported). */
  settled(): Promise<void>;
}

export interface ToolAuditLogDeps {
  /** Told when a line could not be written: the call it describes has already been answered. */
  readonly onError?: (error: unknown) => void;
}

const OUTCOME = { ok: 'ok', refused: 'denied', failed: 'failed' } as const;

export function createToolAuditLog(log: AuditLog, deps: ToolAuditLogDeps = {}): ToolAuditLog {
  let tail: Promise<void> = Promise.resolve();
  let n = 0;
  return {
    audit(entry: ToolAuditEntry): void {
      if (entry.jobId === undefined || entry.storeId === undefined) return;
      const { jobId, storeId } = entry;
      n += 1;
      const requestId = `tool-${jobId}-${String(n)}`;
      tail = tail
        .then(() => log.append({ actorKind: 'ai_job', actorId: jobId, storeId, action: `TOOL ${entry.tool}`, outcome: OUTCOME[entry.outcome], status: entry.status, requestId, ...(entry.code === undefined ? {} : { code: entry.code }) }))
        .catch((error: unknown) => deps.onError?.(error));
    },
    settled: () => tail,
  };
}
