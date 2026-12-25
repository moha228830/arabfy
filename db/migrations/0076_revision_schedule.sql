-- m22 catalog (spec 18.5, CAT-19): the page revision moves at the boundary minute of a schedule. Runs as arabfy_migrator.
--
-- The storefront caches a rendered page under the store's revision (0018), which moves when a row changes. A product that
-- appears or goes at a set time changes no row at that time, so the cache would keep the old page. This function is the
-- revision the storefront reads from now on: the stored counter times 1000, plus how many schedule times of the store have
-- passed (at most 999). Every change to a row still moves the counter, so a rescheduled product is a new bucket; inside one
-- bucket only the clock moves and the count only grows, so a revision is never reused for different pages.
CREATE FUNCTION store_revision_now(p_store uuid) RETURNS bigint
LANGUAGE sql
STABLE
AS $$
  SELECT coalesce((SELECT r.revision FROM store_revision r WHERE r.store_id = p_store), 0) * 1000
         + least(999, coalesce((
             SELECT count(*) FILTER (WHERE p.publish_at <= now()) + count(*) FILTER (WHERE p.unpublish_at <= now())
               FROM catalog_products p
              WHERE p.store_id = p_store AND (p.publish_at IS NOT NULL OR p.unpublish_at IS NOT NULL)), 0))
$$;
GRANT EXECUTE ON FUNCTION store_revision_now(uuid) TO arabfy_app;
