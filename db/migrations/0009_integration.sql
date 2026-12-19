-- m3 integration: what the identity (0007) and stores (0008) migrations left to
-- be joined, the audit storage the HTTP edge writes, and the grants the
-- identity sweeper needs. Runs as arabfy_migrator. Backward-compatible by
-- construction (spec section 6): every change is an added key, column, table or
-- grant, and the new audit columns are optional, so a line written before this
-- migration (and the seeds of other modules' tests) stays valid.

-- ---------------------------------------------------------------------------
-- 1. The keys 0008 could not declare because the accounts table is 0007's.
--    A member is an account; an owner, when there is one, is an account.
--    stores.owner_account_id stays NULLABLE: rows made outside createStore (the
--    seeds of other modules' tests) have no owner. Accounts are never deleted,
--    so the default NO ACTION is the right rule.
-- ---------------------------------------------------------------------------
ALTER TABLE store_members
  ADD CONSTRAINT store_members_account_fkey FOREIGN KEY (account_id) REFERENCES accounts (id);
ALTER TABLE stores
  ADD CONSTRAINT stores_owner_account_fkey FOREIGN KEY (owner_account_id) REFERENCES accounts (id);

-- ---------------------------------------------------------------------------
-- 2. audit_log, store-level lines. 0001 made the table append only (the
--    application and platform roles have no UPDATE, DELETE or TRUNCATE); that
--    stays, and nothing here grants either. A line of the HTTP edge names who
--    acted by KIND as well as id, the request it belongs to, how it ended, and
--    for a refusal the scope the route needed. All optional: the stores module's
--    own lines (in the transaction of the change) have no request.
--    The route pattern goes in `action`, the status in `details`; never a body,
--    a query string or a real id of an order (spec 15.1, 17).
-- ---------------------------------------------------------------------------
ALTER TABLE audit_log
  ADD COLUMN actor_kind text,
  ADD COLUMN request_id text,
  ADD COLUMN outcome text,
  ADD COLUMN scope text,
  ADD CONSTRAINT audit_log_actor_kind_check CHECK (
    actor_kind IS NULL OR actor_kind IN ('owner', 'staff', 'ai_job', 'platform_admin', 'app', 'account', 'worker')
  ),
  ADD CONSTRAINT audit_log_outcome_check CHECK (outcome IS NULL OR outcome IN ('ok', 'denied', 'failed')),
  ADD CONSTRAINT audit_log_scope_check CHECK (scope IS NULL OR scope ~ '^(read|write)_[a-z]+$'),
  ADD CONSTRAINT audit_log_request_id_check CHECK (request_id IS NULL OR char_length(request_id) <= 128);

-- ---------------------------------------------------------------------------
-- 3. account_audit_log: writes that have no store (a password change, a new
--    recovery sheet, an e-mail confirmation). A PLATFORM table like accounts:
--    no store_id and no row level security, so isolation is by privilege. The
--    application role may only append; the platform role may read; nobody but
--    the migrator may change or remove a line. It holds ids, a route pattern, a
--    status and the request id: no e-mail, no password, no code, no token.
--    actor_id has no key to accounts on purpose: a line of the log must never be
--    the thing that fails a request, and accounts are not deleted anyway.
-- ---------------------------------------------------------------------------
CREATE TABLE account_audit_log (
  id uuid PRIMARY KEY,
  actor_kind text NOT NULL,
  actor_id uuid NOT NULL,
  action text NOT NULL,
  outcome text NOT NULL,
  status integer NOT NULL,
  request_id text NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT account_audit_log_actor_kind_check CHECK (actor_kind IN ('account', 'platform_admin')),
  CONSTRAINT account_audit_log_action_check CHECK (char_length(action) BETWEEN 1 AND 200),
  CONSTRAINT account_audit_log_outcome_check CHECK (outcome IN ('ok', 'denied', 'failed')),
  CONSTRAINT account_audit_log_status_check CHECK (status BETWEEN 100 AND 599),
  CONSTRAINT account_audit_log_request_id_check CHECK (char_length(request_id) <= 128)
);

CREATE INDEX account_audit_log_actor_idx ON account_audit_log (actor_id, created_at);

REVOKE ALL ON account_audit_log FROM arabfy_app, arabfy_platform, arabfy_render;
GRANT INSERT ON account_audit_log TO arabfy_app;
GRANT SELECT ON account_audit_log TO arabfy_platform;

-- ---------------------------------------------------------------------------
-- 4. The identity sweeper (not scheduled yet): it deletes what has expired.
--    0007 granted the application role no DELETE on these, because nothing
--    deleted them. auth_attempts and signup_allowlist already have it.
--    Nothing is granted on accounts or recovery_codes: neither is ever deleted.
-- ---------------------------------------------------------------------------
GRANT DELETE ON sessions, stream_tickets, email_confirmations TO arabfy_app;
