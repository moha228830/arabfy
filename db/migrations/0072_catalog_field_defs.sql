-- m22 catalog (spec 18.5, CAT-21): custom fields per category. A definition belongs to a collection (the category) and
-- has a type: text, number, boolean, choice from a list, or date. A product's value is a typed column, so a storefront
-- filter and a smart collection compare real numbers and dates, not text. Runs as arabfy_migrator. New tables only.
--
-- A value names its definition AND the definition's type, held together by a composite foreign key, so a number can
-- never sit in a text field whatever the code does.
CREATE TABLE catalog_field_defs (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  collection_id uuid NOT NULL,
  key text NOT NULL,
  position smallint NOT NULL DEFAULT 0,
  name_ar text NOT NULL DEFAULT '',
  name_en text NOT NULL DEFAULT '',
  type text NOT NULL,
  -- For a choice: [{ "value": "red", "ar": "أحمر", "en": "Red" }]; '[]' for every other type.
  choices jsonb NOT NULL DEFAULT '[]'::jsonb,
  filterable boolean NOT NULL DEFAULT false,
  PRIMARY KEY (store_id, id),
  CONSTRAINT catalog_field_defs_type_key UNIQUE (store_id, id, type),
  CONSTRAINT catalog_field_defs_key_key UNIQUE (store_id, collection_id, key),
  FOREIGN KEY (store_id, collection_id) REFERENCES catalog_collections (store_id, id) ON DELETE CASCADE,
  CONSTRAINT catalog_field_defs_key_check CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  CONSTRAINT catalog_field_defs_name_check CHECK (btrim(name_ar) <> '' OR btrim(name_en) <> ''),
  CONSTRAINT catalog_field_defs_name_length_check CHECK (char_length(name_ar) <= 100 AND char_length(name_en) <= 100),
  CONSTRAINT catalog_field_defs_type_check CHECK (type IN ('text', 'number', 'boolean', 'choice', 'date')),
  CONSTRAINT catalog_field_defs_choices_check CHECK (
    jsonb_typeof(choices) = 'array' AND jsonb_array_length(choices) <= 50
    AND ((type = 'choice') = (jsonb_array_length(choices) > 0))
  ),
  CONSTRAINT catalog_field_defs_position_check CHECK (position BETWEEN 0 AND 39)
);
CREATE INDEX catalog_field_defs_collection_idx ON catalog_field_defs (store_id, collection_id, position);

CREATE TABLE catalog_product_field_values (
  store_id uuid NOT NULL REFERENCES stores (id),
  product_id uuid NOT NULL,
  def_id uuid NOT NULL,
  type text NOT NULL,
  value_text text,
  value_number numeric(30, 6),
  value_bool boolean,
  value_date date,
  PRIMARY KEY (store_id, product_id, def_id),
  FOREIGN KEY (store_id, product_id) REFERENCES catalog_products (store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (store_id, def_id, type) REFERENCES catalog_field_defs (store_id, id, type) ON DELETE CASCADE,
  CONSTRAINT catalog_product_field_values_one_check CHECK (
    num_nonnulls(value_text, value_number, value_bool, value_date) = 1
    AND CASE type
      WHEN 'text' THEN value_text IS NOT NULL AND char_length(value_text) <= 200
      WHEN 'choice' THEN value_text IS NOT NULL AND char_length(value_text) <= 100
      WHEN 'number' THEN value_number IS NOT NULL
      WHEN 'boolean' THEN value_bool IS NOT NULL
      WHEN 'date' THEN value_date IS NOT NULL
    END
  )
);
CREATE INDEX catalog_product_field_values_def_idx ON catalog_product_field_values (store_id, def_id);

ALTER TABLE catalog_field_defs ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_field_defs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON catalog_field_defs
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE catalog_product_field_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_product_field_values FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON catalog_product_field_values
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

CREATE CONSTRAINT TRIGGER store_revision_ins_del AFTER INSERT OR DELETE ON catalog_field_defs
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_revision_bump();
CREATE CONSTRAINT TRIGGER store_revision_upd AFTER UPDATE ON catalog_field_defs
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION store_revision_bump();
CREATE CONSTRAINT TRIGGER store_revision_ins_del AFTER INSERT OR DELETE ON catalog_product_field_values
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_revision_bump();
CREATE CONSTRAINT TRIGGER store_revision_upd AFTER UPDATE ON catalog_product_field_values
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION store_revision_bump();
