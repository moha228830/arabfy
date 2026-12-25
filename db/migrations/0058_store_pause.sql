-- m18 UI-16: a store the owner pauses for a while. Expand only.
--
-- A pause is not a state of the life cycle: the store stays `active`, so it does not enter the table of moves, does
-- not start the 30 days that end in deletion, and resuming needs no permission beyond the owner's. What the pause
-- adds is one column, the moment it began. The storefront and the checkout read it with the rest of the store.
--
-- A page of the storefront is kept under the store's revision (migration 0018), and the stores table has no
-- store_id for that trigger, so the function that pauses bumps the revision itself, the way the trigger does, in the
-- same transaction: the kept page of the live store is then never asked for again.
ALTER TABLE stores ADD COLUMN paused_at timestamptz;

-- The state of a store as the application reads it, with the pause. A function cannot gain a column in place.
DROP FUNCTION current_store();
CREATE FUNCTION current_store() RETURNS TABLE (
  id uuid, name text, subdomain text, status text, currency text, default_locale text,
  starred boolean, owner_account_id uuid, created_at timestamptz, approved_at timestamptz,
  suspended_at timestamptz, closed_at timestamptz, status_changed_at timestamptz, closed_from text,
  paused_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT s.id, s.name, s.subdomain, s.status, s.currency, s.default_locale, s.starred, s.owner_account_id,
         s.created_at, s.approved_at, s.suspended_at, s.closed_at, s.status_changed_at, s.closed_from, s.paused_at
  FROM public.stores AS s
  WHERE s.id = NULLIF(current_setting('app.store_id', true), '')::uuid
$$;

GRANT EXECUTE ON FUNCTION current_store() TO arabfy_app;

-- Pauses (p_paused) or resumes one store. Only an active store pauses; a store already in the state asked for is
-- refused, so the use case's own check has the database behind it.
CREATE FUNCTION pause_store(p_id uuid, p_paused boolean, p_at timestamptz) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM public.store_assert_context(p_id, p_at);
  UPDATE public.stores
     SET paused_at = CASE WHEN p_paused THEN p_at END
   WHERE id = p_id
     AND (p_paused AND status = 'active' AND paused_at IS NULL OR NOT p_paused AND paused_at IS NOT NULL);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'stores.pause: the store is absent, not active, or already in that state' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.store_revision AS r (store_id, revision) VALUES (p_id, 1)
    ON CONFLICT (store_id) DO UPDATE SET revision = r.revision + 1;
END
$$;

REVOKE ALL ON FUNCTION pause_store(uuid, boolean, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pause_store(uuid, boolean, timestamptz) TO arabfy_app;
