-- m15: a build whose working draft moved while it ran (spec 11.4.1) gets its own failure reason, `draft_moved`,
-- instead of the generic `engine_error`: the merchant is told to ask again on top of the latest edit.
-- Runs as arabfy_migrator. Backward-compatible: the check only gains a value; no row changes.
ALTER TABLE build_jobs DROP CONSTRAINT build_jobs_failure_reason_check;
ALTER TABLE build_jobs ADD CONSTRAINT build_jobs_failure_reason_check CHECK (
  failure_reason IS NULL OR failure_reason IN (
    'provider_unavailable', 'budget_exhausted', 'design_rejected', 'nothing_changed',
    'recoveries_exhausted', 'engine_error', 'busy', 'draft_moved'
  )
);
