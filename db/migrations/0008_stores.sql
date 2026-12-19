-- m3 stores: the store as a business object, its members, its locations and its
-- life (spec 3, 7, 8, 15.1 and the store life cycle of 17). Runs as
-- arabfy_migrator. Backward-compatible by construction (spec 6).
--
-- The rules live HERE, in the database, so no code path can get around them:
--   * the life cycle table of spec 17, with who may move a store (SEC-15), the
--     30-day window to reopen and the 30 days before deletion;
--   * a subdomain is unique among stores that are not deleted, and a deleted
--     store's name stays reserved for 90 days (IDN-1);
--   * one owner per store, never removed and never demoted (spec 3);
--   * one default location per store (spec 15.1).
--
-- The application role cannot even read `stores` (spec 7.1), so it reaches the
-- table only through the SECURITY DEFINER functions below. Each takes the store
-- id and refuses unless it is the store the transaction was opened for
-- (withStore): a function can never touch another store than its caller's.
--
-- Time: every instant is given by the application from its injected clock
-- through the transaction-local setting app.store_at, never by now(). The
-- caller kind of a move is named the same way, in app.lifecycle_caller.
--
-- account_id carries no foreign key: the accounts table belongs to the identity
-- module (0007); the integration adds the key.

-- ---------------------------------------------------------------------------
-- The table of spec 17 (it mirrors LIFECYCLE_TRANSITIONS in
-- src/modules/stores/domain/lifecycle.ts; a generated test compares the two).
-- ---------------------------------------------------------------------------
CREATE FUNCTION store_transition_allowed(from_status text, to_status text, caller text)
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
      ('closed', 'deleted', 'worker')
    ) AS t (from_status, to_status, caller)
    WHERE t.from_status = $1 AND t.to_status = $2 AND t.caller = $3
  )
$$;

-- The time of the running use case: the injected clock's reading, or now() when
-- nobody gave one (a superuser repairing by hand).
CREATE FUNCTION store_clock() RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(NULLIF(current_setting('app.store_at', true), '')::timestamptz, now())
$$;

-- ---------------------------------------------------------------------------
-- stores: what the page calls a "project". Rows made outside createStore (the
-- seeds of other modules' tests) take the defaults and have no owner.
-- ---------------------------------------------------------------------------
ALTER TABLE stores
  ADD COLUMN name text NOT NULL DEFAULT '',
  ADD COLUMN owner_account_id uuid,
  ADD COLUMN currency text NOT NULL DEFAULT 'SAR',
  ADD COLUMN default_locale text NOT NULL DEFAULT 'ar',
  ADD COLUMN starred boolean NOT NULL DEFAULT false,
  -- First time the store became active; it never clears.
  ADD COLUMN approved_at timestamptz,
  -- While suspended: since when.
  ADD COLUMN suspended_at timestamptz,
  -- While closed (and after, once deleted): when the owner closed it.
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN status_changed_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT stores_name_check CHECK (char_length(name) <= 80),
  -- The same eight currencies as src/kernel/money/currencies.ts.
  ADD CONSTRAINT stores_currency_check CHECK (currency IN ('KWD', 'BHD', 'OMR', 'QAR', 'SAR', 'AED', 'EGP', 'USD')),
  ADD CONSTRAINT stores_locale_check CHECK (default_locale IN ('ar', 'en')),
  ADD CONSTRAINT stores_closed_at_check CHECK (status <> 'closed' OR closed_at IS NOT NULL),
  ADD CONSTRAINT stores_suspended_at_check CHECK (status <> 'suspended' OR suspended_at IS NOT NULL);

-- A name is unique among stores that are not deleted; a deleted store's name is
-- free again only after the 90 days, which the trigger below enforces.
ALTER TABLE stores DROP CONSTRAINT stores_subdomain_key;
CREATE UNIQUE INDEX stores_subdomain_live_key ON stores (subdomain) WHERE status <> 'deleted';
CREATE INDEX stores_subdomain_idx ON stores (subdomain);
-- What the worker scans: closed stores, oldest first.
CREATE INDEX stores_closed_idx ON stores (closed_at) WHERE status = 'closed';

-- A host that names both a live store and an older deleted one is the live one.
CREATE OR REPLACE FUNCTION resolve_store(host text)
RETURNS TABLE (id uuid, status text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT s.id, s.status
  FROM public.stores AS s
  WHERE s.subdomain = split_part(split_part(lower(host), ':', 1), '.', 1)
  ORDER BY (s.status = 'deleted'), s.created_at DESC
  LIMIT 1
$$;

-- ---------------------------------------------------------------------------
-- The guard on stores: the life cycle, the subdomain reservation, what never
-- changes.
-- ---------------------------------------------------------------------------
CREATE FUNCTION stores_guard() RETURNS trigger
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
    IF OLD.status = 'closed' AND NEW.status = 'active' AND moment >= OLD.closed_at + interval '30 days' THEN
      RAISE EXCEPTION 'stores.window: a store closed more than 30 days ago cannot be reopened'
        USING ERRCODE = 'check_violation';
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
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER guard BEFORE INSERT OR UPDATE ON stores
  FOR EACH ROW EXECUTE FUNCTION stores_guard();

-- ---------------------------------------------------------------------------
-- store_members: who works in a store (spec 3). A tenant table.
-- ---------------------------------------------------------------------------
CREATE FUNCTION store_groups_distinct(g text[]) RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT (SELECT count(DISTINCT x) FROM unnest(g) AS x) = cardinality(g)
$$;

-- A CHECK runs as whoever writes the row.
GRANT EXECUTE ON FUNCTION store_groups_distinct(text[]) TO arabfy_app;

CREATE TABLE store_members (
  store_id uuid NOT NULL REFERENCES stores (id),
  account_id uuid NOT NULL,
  role text NOT NULL,
  -- The permission groups the owner ticked (the names of STAFF_GROUPS).
  staff_groups text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, account_id),
  CONSTRAINT store_members_role_check CHECK (role IN ('owner', 'staff')),
  CONSTRAINT store_members_groups_check CHECK (
    staff_groups <@ ARRAY['catalog', 'orders', 'content', 'theme', 'settings']::text[]
    AND store_groups_distinct(staff_groups)
  ),
  -- The owner holds everything already; groups are for staff.
  CONSTRAINT store_members_owner_groups_check CHECK (role <> 'owner' OR cardinality(staff_groups) = 0)
);

-- Exactly one owner per store.
CREATE UNIQUE INDEX store_members_one_owner_key ON store_members (store_id) WHERE role = 'owner';
-- "My stores": every membership of one account, across stores.
CREATE INDEX store_members_account_idx ON store_members (account_id);

ALTER TABLE store_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_members FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON store_members
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- An account lists its stores across stores, and the edge asks "is this account
-- a member here" before it knows which store to open: the platform role reads.
CREATE POLICY platform_read ON store_members FOR SELECT TO arabfy_platform
  USING (true);

CREATE FUNCTION store_members_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.role = 'owner' THEN
      RAISE EXCEPTION 'store_members.owner_protected: the owner of a store cannot be removed'
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.store_id <> OLD.store_id OR NEW.account_id <> OLD.account_id OR NEW.role <> OLD.role THEN
    RAISE EXCEPTION 'store_members.immutable: who, where and in what role never change (the owner cannot be demoted)'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER guard BEFORE UPDATE OR DELETE ON store_members
  FOR EACH ROW EXECUTE FUNCTION store_members_guard();

-- ---------------------------------------------------------------------------
-- locations: where stock lives (spec 15.1). Each store has one default.
-- ---------------------------------------------------------------------------
CREATE TABLE locations (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  name text NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT locations_name_check CHECK (char_length(name) BETWEEN 1 AND 80)
);

CREATE UNIQUE INDEX locations_one_default_key ON locations (store_id) WHERE is_default;

ALTER TABLE locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE locations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON locations
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

CREATE FUNCTION locations_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF OLD.is_default AND (TG_OP = 'DELETE' OR NOT NEW.is_default) THEN
    RAISE EXCEPTION 'locations.default_protected: the default location is neither deleted nor demoted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.is_default AND NOT OLD.is_default THEN
    RAISE EXCEPTION 'locations.default_protected: the default location is the one made with the store'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;

CREATE TRIGGER guard BEFORE UPDATE OR DELETE ON locations
  FOR EACH ROW EXECUTE FUNCTION locations_guard();

-- ---------------------------------------------------------------------------
-- The only way the application writes a store row.
-- ---------------------------------------------------------------------------
CREATE FUNCTION store_assert_context(p_id uuid, p_at timestamptz) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF p_id IS DISTINCT FROM NULLIF(current_setting('app.store_id', true), '')::uuid THEN
    RAISE EXCEPTION 'stores.context: this transaction was not opened for that store'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.store_at', p_at::text, true);
END
$$;

-- One transaction makes the store, its owner and its default location.
CREATE FUNCTION create_store(
  p_id uuid, p_name text, p_subdomain text, p_currency text, p_locale text,
  p_owner uuid, p_location_id uuid, p_location_name text, p_at timestamptz
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.store_assert_context(p_id, p_at);
  IF char_length(btrim(p_name)) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'stores.name: a store has a name of 1 to 80 characters' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.stores (id, name, subdomain, currency, default_locale, owner_account_id, created_at, status_changed_at)
    VALUES (p_id, btrim(p_name), p_subdomain, p_currency, p_locale, p_owner, p_at, p_at);
  INSERT INTO public.store_members (store_id, account_id, role, created_at)
    VALUES (p_id, p_owner, 'owner', p_at);
  INSERT INTO public.locations (store_id, id, name, is_default, created_at)
    VALUES (p_id, p_location_id, p_location_name, true, p_at);
END
$$;

-- One move along the table of spec 17. The trigger is the judge.
CREATE FUNCTION move_store(p_id uuid, p_to text, p_caller text, p_at timestamptz) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.store_assert_context(p_id, p_at);
  PERFORM set_config('app.lifecycle_caller', p_caller, true);
  UPDATE public.stores SET status = p_to WHERE id = p_id AND status <> p_to;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stores.transition: the store is absent or already %', p_to USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.lifecycle_caller', '', true);
END
$$;

CREATE FUNCTION rename_store(p_id uuid, p_name text) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.store_assert_context(p_id, now());
  IF char_length(btrim(p_name)) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'stores.name: a store has a name of 1 to 80 characters' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.stores SET name = btrim(p_name) WHERE id = p_id AND status <> 'deleted';
END
$$;

CREATE FUNCTION star_store(p_id uuid, p_starred boolean) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.store_assert_context(p_id, now());
  UPDATE public.stores SET starred = p_starred WHERE id = p_id AND status <> 'deleted';
END
$$;

CREATE FUNCTION change_store_subdomain(p_id uuid, p_subdomain text, p_at timestamptz) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.store_assert_context(p_id, p_at);
  UPDATE public.stores SET subdomain = p_subdomain WHERE id = p_id AND status <> 'deleted';
END
$$;

-- The store of this transaction, whole. The application cannot read `stores`;
-- it reads its own row here and no other.
CREATE FUNCTION current_store() RETURNS TABLE (
  id uuid, name text, subdomain text, status text, currency text, default_locale text,
  starred boolean, owner_account_id uuid, created_at timestamptz, approved_at timestamptz,
  suspended_at timestamptz, closed_at timestamptz, status_changed_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT s.id, s.name, s.subdomain, s.status, s.currency, s.default_locale, s.starred, s.owner_account_id,
         s.created_at, s.approved_at, s.suspended_at, s.closed_at, s.status_changed_at
  FROM public.stores AS s
  WHERE s.id = NULLIF(current_setting('app.store_id', true), '')::uuid
$$;

GRANT EXECUTE ON FUNCTION
  create_store(uuid, text, text, text, text, uuid, uuid, text, timestamptz),
  move_store(uuid, text, text, timestamptz),
  rename_store(uuid, text),
  star_store(uuid, boolean),
  change_store_subdomain(uuid, text, timestamptz),
  current_store()
TO arabfy_app;
