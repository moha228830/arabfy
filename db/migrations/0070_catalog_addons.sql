-- m22 catalog (spec 18.5, CAT-13 to CAT-16): add-ons. A product has groups of add-ons; a group says how many
-- options a shopper must and may take; an option has a price difference in the store's smallest currency unit.
-- Runs as arabfy_migrator. New tables only.
--
-- `required` is not a second fact: a group is required exactly when it asks for at least one choice.
-- The price of an option is read from here on the server for every line (ORD-1); a browser only names option ids.
-- An option is never referenced by an order: the order keeps a copy of what was chosen (0071).
CREATE TABLE catalog_addon_groups (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  product_id uuid NOT NULL,
  position smallint NOT NULL DEFAULT 0,
  name_ar text NOT NULL DEFAULT '',
  name_en text NOT NULL DEFAULT '',
  min_choices smallint NOT NULL DEFAULT 0,
  max_choices smallint NOT NULL DEFAULT 1,
  required boolean GENERATED ALWAYS AS (min_choices >= 1) STORED,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, product_id) REFERENCES catalog_products (store_id, id) ON DELETE CASCADE,
  CONSTRAINT catalog_addon_groups_position_key UNIQUE (store_id, product_id, position),
  CONSTRAINT catalog_addon_groups_position_check CHECK (position BETWEEN 0 AND 9),
  CONSTRAINT catalog_addon_groups_name_check CHECK (btrim(name_ar) <> '' OR btrim(name_en) <> ''),
  CONSTRAINT catalog_addon_groups_name_length_check CHECK (char_length(name_ar) <= 100 AND char_length(name_en) <= 100),
  CONSTRAINT catalog_addon_groups_choices_check CHECK (min_choices >= 0 AND max_choices >= 1 AND min_choices <= max_choices AND max_choices <= 50)
);
CREATE INDEX catalog_addon_groups_product_idx ON catalog_addon_groups (store_id, product_id, position);

CREATE TABLE catalog_addon_options (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  group_id uuid NOT NULL,
  -- The product is held here too so the one question "this option belongs to this product" is one lookup.
  product_id uuid NOT NULL,
  position smallint NOT NULL DEFAULT 0,
  name_ar text NOT NULL DEFAULT '',
  name_en text NOT NULL DEFAULT '',
  price_delta_amount bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, group_id) REFERENCES catalog_addon_groups (store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (store_id, product_id) REFERENCES catalog_products (store_id, id) ON DELETE CASCADE,
  CONSTRAINT catalog_addon_options_position_key UNIQUE (store_id, group_id, position),
  CONSTRAINT catalog_addon_options_position_check CHECK (position BETWEEN 0 AND 49),
  CONSTRAINT catalog_addon_options_name_check CHECK (btrim(name_ar) <> '' OR btrim(name_en) <> ''),
  CONSTRAINT catalog_addon_options_name_length_check CHECK (char_length(name_ar) <= 100 AND char_length(name_en) <= 100),
  CONSTRAINT catalog_addon_options_delta_check CHECK (price_delta_amount >= 0 AND price_delta_amount <= 1000000000000)
);
CREATE INDEX catalog_addon_options_group_idx ON catalog_addon_options (store_id, group_id, position);
CREATE INDEX catalog_addon_options_product_idx ON catalog_addon_options (store_id, product_id);

ALTER TABLE catalog_addon_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_addon_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON catalog_addon_groups
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE catalog_addon_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_addon_options FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON catalog_addon_options
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- Every change of an add-on may change a page: the pages' revision moves with it (0018).
CREATE CONSTRAINT TRIGGER store_revision_ins_del AFTER INSERT OR DELETE ON catalog_addon_groups
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_revision_bump();
CREATE CONSTRAINT TRIGGER store_revision_upd AFTER UPDATE ON catalog_addon_groups
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION store_revision_bump();
CREATE CONSTRAINT TRIGGER store_revision_ins_del AFTER INSERT OR DELETE ON catalog_addon_options
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_revision_bump();
CREATE CONSTRAINT TRIGGER store_revision_upd AFTER UPDATE ON catalog_addon_options
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION store_revision_bump();
