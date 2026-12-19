-- m3 hardening. Runs as arabfy_migrator. Two changes, each a defect found in
-- review of 0007 and 0008:
--   1. A closed store reopens to the state it was closed FROM (below).
--   2. Recovery codes are stored salted (the end of this file).

-- ---------------------------------------------------------------------------
-- 1. The life cycle: closed -> suspended, and the origin of a closing.
--    Before this, a platform admin's suspension could be laundered: the owner
--    closed the suspended store and reopened it as active. Now the guard records
--    the state a store was closed from, and a reopening must go back to it.
--    Rows closed before this migration were closed from `active` as far as
--    anything recorded (a suspended store's closing was not told apart).
-- ---------------------------------------------------------------------------
ALTER TABLE stores
  ADD COLUMN closed_from text,
  ADD CONSTRAINT stores_closed_from_check CHECK (closed_from IS NULL OR closed_from IN ('active', 'suspended'));

UPDATE stores SET closed_from = 'active' WHERE status = 'closed';

CREATE OR REPLACE FUNCTION store_transition_allowed(from_status text, to_status text, caller text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM (VALUES
      ('pending_review', 'active', 'platform_admin'),
      ('active', 'suspended', 'platform_admin'),
      ('active', 'closed', 'owner'),
      ('suspended', 'active', 'platform_admin'),
      ('suspended', 'closed', 'owner'),
      ('closed', 'active', 'owner'),
      ('closed', 'suspended', 'owner'),
      ('closed', 'deleted', 'worker')
    ) AS t (from_status, to_status, caller)
    WHERE t.from_status = $1 AND t.to_status = $2 AND t.caller = $3
  )
$$;

CREATE OR REPLACE FUNCTION stores_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  caller text := NULLIF(current_setting('app.lifecycle_caller', true), '');
  moment timestamptz := public.store_clock();
  is_super boolean := coalesce((SELECT r.rolsuper FROM pg_roles r WHERE r.rolname = session_user), false);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.created_at <> OLD.created_at
       OR (OLD.owner_account_id IS NOT NULL AND NEW.owner_account_id IS DISTINCT FROM OLD.owner_account_id) THEN
      RAISE EXCEPTION 'stores.immutable: the id, the creation time and the owner of a store never change'
        USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF NEW.status <> 'pending_review' AND NOT is_super THEN
    RAISE EXCEPTION 'stores.born_pending: a store is created pending review, not as %', NEW.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- IDN-1: the name of a store deleted less than 90 days ago is not given away.
  -- The advisory lock makes two moves on one name wait for each other, so a
  -- deletion in flight cannot be raced past the check.
  IF NEW.status <> 'deleted' AND (TG_OP = 'INSERT' OR NEW.subdomain <> OLD.subdomain) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('stores.subdomain:' || NEW.subdomain, 0));
    IF EXISTS (
      SELECT 1 FROM public.stores d
      WHERE d.subdomain = NEW.subdomain AND d.status = 'deleted' AND d.id <> NEW.id
        AND d.deleted_at + interval '90 days' > moment
    ) THEN
      RAISE EXCEPTION 'stores.subdomain_held: % belongs to a store deleted less than 90 days ago', NEW.subdomain
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.status <> OLD.status THEN
    IF caller IS NULL THEN
      -- Nobody named a caller. Only a superuser (a repair by hand, or a seed)
      -- may move a store that way; the application never can.
      IF NOT is_super THEN
        RAISE EXCEPTION 'stores.transition: a move names its caller' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF NOT public.store_transition_allowed(OLD.status, NEW.status, caller) THEN
      RAISE EXCEPTION 'stores.transition: % -> % is not allowed for %', OLD.status, NEW.status, caller
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status = 'closed' AND NEW.status IN ('active', 'suspended') THEN
      -- A reopening returns to the state the store was closed from, so a
      -- suspension cannot be shed by closing and reopening.
      IF NEW.status <> coalesce(OLD.closed_from, 'active') THEN
        RAISE EXCEPTION 'stores.reopen: a store closed from % reopens as %, not as %',
          coalesce(OLD.closed_from, 'active'), coalesce(OLD.closed_from, 'active'), NEW.status
          USING ERRCODE = 'check_violation';
      END IF;
      IF moment >= OLD.closed_at + interval '30 days' THEN
        RAISE EXCEPTION 'stores.window: a store closed more than 30 days ago cannot be reopened'
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    IF NEW.status = 'deleted' THEN
      IF moment < OLD.closed_at + interval '30 days' THEN
        RAISE EXCEPTION 'stores.window: a store is deleted 30 days after it was closed, not before'
          USING ERRCODE = 'check_violation';
      END IF;
      -- Free the name to nobody until the reservation ends: lock it too.
      PERFORM pg_advisory_xact_lock(hashtextextended('stores.subdomain:' || NEW.subdomain, 0));
      NEW.deleted_at := moment;
    END IF;
    NEW.status_changed_at := moment;
    IF NEW.status = 'active' THEN NEW.approved_at := coalesce(OLD.approved_at, moment); END IF;
    NEW.suspended_at := CASE WHEN NEW.status = 'suspended' THEN moment END;
    NEW.closed_at := CASE NEW.status WHEN 'closed' THEN moment WHEN 'deleted' THEN OLD.closed_at END;
    NEW.closed_from := CASE NEW.status WHEN 'closed' THEN OLD.status WHEN 'deleted' THEN OLD.closed_from END;
  END IF;
  RETURN NEW;
END
$$;

-- The store's own row, with where it was closed from: the use case picks the
-- reopening target by it. A function's result type cannot change in place.
DROP FUNCTION current_store();
CREATE FUNCTION current_store() RETURNS TABLE (
  id uuid, name text, subdomain text, status text, currency text, default_locale text,
  starred boolean, owner_account_id uuid, created_at timestamptz, approved_at timestamptz,
  suspended_at timestamptz, closed_at timestamptz, status_changed_at timestamptz, closed_from text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT s.id, s.name, s.subdomain, s.status, s.currency, s.default_locale, s.starred, s.owner_account_id,
         s.created_at, s.approved_at, s.suspended_at, s.closed_at, s.status_changed_at, s.closed_from
  FROM public.stores AS s
  WHERE s.id = NULLIF(current_setting('app.store_id', true), '')::uuid
$$;

GRANT EXECUTE ON FUNCTION current_store() TO arabfy_app;

-- ---------------------------------------------------------------------------
-- 2. Recovery codes: salted scrypt instead of unsalted SHA-256.
--    A code is 12 characters of a 30-symbol alphabet, about 59 bits: too little
--    to keep behind a bare SHA-256, which a leaked database would give up by
--    brute force. The stored form is `scrypt$N$r$p$salt$key` (hex), a fresh salt
--    per code, the form nobel's panel writes. A salted value is never equal to
--    another, so the unique key on the hash had nothing left to guard.
--    A sheet printed under the old form cannot be converted (the codes are not
--    stored), so its unspent codes are revoked: the owner prints a new sheet
--    with the password. Their rows stay, as history, and may keep the old form
--    only while they are spent or revoked.
-- ---------------------------------------------------------------------------
UPDATE recovery_codes SET revoked_at = now()
WHERE code_hash ~ '^[0-9a-f]{64}$' AND used_at IS NULL AND revoked_at IS NULL;

ALTER TABLE recovery_codes
  DROP CONSTRAINT recovery_codes_hash_key,
  DROP CONSTRAINT recovery_codes_hash_check,
  ADD CONSTRAINT recovery_codes_hash_check CHECK (
    code_hash ~ '^scrypt\$[0-9]+\$[0-9]+\$[0-9]+\$[0-9a-f]+\$[0-9a-f]+$'
    OR (code_hash ~ '^[0-9a-f]{64}$' AND (used_at IS NOT NULL OR revoked_at IS NOT NULL))
  );
