-- m18 ORD-29: the orders list is paged by (created_at, id), newest first, and searched by customer name. Expand only.
--
-- orders_list_idx (0017) is (store_id, created_at DESC, id): its id runs ascending, so a list that orders by both
-- descending cannot walk it without a sort. This one runs both ways the list does. The old index stays for the
-- version still running; a later `-- contract:` step drops it.
CREATE INDEX orders_keyset_idx ON orders (store_id, created_at DESC, id DESC);

-- A name is searched in the folded form (catalog_search_normalize: case, hamza, ta marbuta and the digits), the way the
-- catalog's search is, and LIKE '%word%' on it is served by trigrams. pg_trgm is created by db/bootstrap.sql (the
-- migrator may not create extensions); where it is absent the search still works, by a scan of the store's orders.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    EXECUTE 'CREATE INDEX orders_name_trgm_idx ON orders USING gin (catalog_search_normalize(contact_name) gin_trgm_ops)';
  END IF;
END
$$;
