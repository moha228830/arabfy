-- m17 scale-out (spec 18.1, SCL-8): the lease every periodic job takes before it runs. Runs as arabfy_migrator.
-- Backward-compatible by construction (spec section 6): one new table, nothing renamed or dropped.
--
-- One row per job. A worker takes the row when it is absent or expired (a single INSERT ... ON CONFLICT DO
-- UPDATE ... WHERE expires_at < now()), keeps it with a heartbeat while the job runs, and when the job ends moves
-- `expires_at` to the end of the job's interval, so two workers on one database run each job once per interval and a
-- stopped holder hands the job over once its lease runs out. The time is the database's own (now()), so workers on
-- different hosts need no agreeing clocks. No session-level advisory lock is used: it would break behind a
-- transaction-mode pooler.
--
--   name        the job ('outbox', 'notifications', 'expiry', 'build_success', 'retention', 'carts')
--   holder      which process holds it now: an opaque id, never a person
--   expires_at  when another worker may take the job
-- A PLATFORM table: no store_id and no RLS. The application role alone writes it (the platform role has no grant).
CREATE TABLE job_leases (
  name text PRIMARY KEY,
  holder text NOT NULL,
  expires_at timestamptz NOT NULL,
  CONSTRAINT job_leases_name_check CHECK (name ~ '^[a-z][a-z0-9_]*$'),
  CONSTRAINT job_leases_holder_check CHECK (char_length(holder) BETWEEN 1 AND 200)
);

REVOKE ALL ON job_leases FROM arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE ON job_leases TO arabfy_app;
