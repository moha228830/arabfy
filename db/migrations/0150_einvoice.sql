-- Spec 18.9 (m24 part B, ZTC-6 to ZTC-16): the ZATCA e-invoicing unit of a store, the documents waiting to be signed, and what each signed
-- document is and what ZATCA answered. Runs as arabfy_migrator. Adds only: new tables, new functions, and triggers on part A's two document
-- tables that do nothing for a store without an active unit.
--
-- The base keeps what is a legal record or a sequence; the app (src/apps/zatca) only formats, signs and talks to ZATCA:
--   einvoice_units        one per store to start: the environment, how far onboarding got, the counter (ICV) and the hash of the last document (PIH)
--   einvoice_pending      a document part A issued for a store whose unit was active, waiting for its place in the chain
--   einvoice_submissions  a signed document: its place (ICV, PIH), its XML, its hash, its QR, and ZATCA's answer
--
-- The database says what no code may get around:
--   * the counter moves by exactly one, with the hash of the document that took that number, and a submission takes exactly the next
--     number and the hash of the one before (the first takes ZATCA's published start): so no number is used twice or skipped, whatever
--     the code does, and a rollback leaves no hole;
--   * a signed document's XML, hash, QR, UUID and place never change, and nothing is removed;
--   * a document's answer is final once ZATCA gave it (reported, accepted with warnings, rejected).
-- The private key and the certificates are NOT here: they are in store_secrets (0047), sealed.

CREATE TABLE einvoice_units (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  app_id text NOT NULL DEFAULT 'zatca',
  environment text NOT NULL,
  -- draft: details saved; csid_issued: the compliance certificate is held; checked: the sample documents passed; active: the production certificate is held
  state text NOT NULL DEFAULT 'draft',
  unit_name text NOT NULL,
  branch text NOT NULL,
  industry text NOT NULL,
  short_address text NOT NULL,
  street text NOT NULL,
  building_number text NOT NULL,
  district text NOT NULL,
  city text NOT NULL,
  postal_code text NOT NULL,
  id_scheme text NOT NULL DEFAULT 'CRN',
  id_number text NOT NULL,
  exemption_code text NOT NULL DEFAULT 'VATEX-SA-29',
  compliance_request_id text NOT NULL DEFAULT '',
  -- the step that failed last and why (ZATCA's own messages, never a key); both empty when the last step went well
  failed_step text,
  failure jsonb,
  icv bigint NOT NULL DEFAULT 0,
  pih text NOT NULL DEFAULT 'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  CONSTRAINT einvoice_units_one_per_store UNIQUE (store_id),
  CONSTRAINT einvoice_units_environment_check CHECK (environment IN ('sandbox', 'simulation', 'production')),
  CONSTRAINT einvoice_units_state_check CHECK (state IN ('draft', 'csid_issued', 'checked', 'active')),
  CONSTRAINT einvoice_units_scheme_check CHECK (id_scheme IN ('CRN', 'MOM', 'MLS', '700', 'SAG', 'OTH')),
  CONSTRAINT einvoice_units_exemption_check CHECK (exemption_code IN ('VATEX-SA-29', 'VATEX-SA-29-7', 'VATEX-SA-30')),
  CONSTRAINT einvoice_units_shape_check CHECK (
    building_number ~ '^[0-9]{4}$' AND postal_code ~ '^[0-9]{5}$' AND short_address ~ '^[A-Za-z0-9 ]{4,20}$' AND id_number ~ '^[A-Za-z0-9]{1,30}$'
    AND btrim(unit_name) <> '' AND btrim(branch) <> '' AND btrim(industry) <> '' AND btrim(street) <> '' AND btrim(district) <> '' AND btrim(city) <> ''),
  CONSTRAINT einvoice_units_text_check CHECK (
    char_length(unit_name) <= 100 AND char_length(branch) <= 100 AND char_length(industry) <= 100 AND char_length(street) <= 150
    AND char_length(district) <= 100 AND char_length(city) <= 100),
  CONSTRAINT einvoice_units_counter_check CHECK (icv >= 0),
  CONSTRAINT einvoice_units_failure_check CHECK ((failed_step IS NULL) = (failure IS NULL) AND (failure IS NULL OR jsonb_typeof(failure) = 'object'))
);
ALTER TABLE einvoice_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE einvoice_units FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON einvoice_units USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE ALL ON einvoice_units FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE ON einvoice_units TO arabfy_app;

CREATE TABLE einvoice_pending (
  store_id uuid NOT NULL REFERENCES stores (id),
  document_kind text NOT NULL,
  document_id uuid NOT NULL,
  issued_at timestamptz NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT now(),
  -- the order the documents were queued in: a credit note is queued after its invoice, so it never takes a place before it, whatever the two clocks said
  seq bigint GENERATED ALWAYS AS IDENTITY,
  PRIMARY KEY (store_id, document_kind, document_id),
  CONSTRAINT einvoice_pending_kind_check CHECK (document_kind IN ('invoice', 'credit_note'))
);
CREATE INDEX einvoice_pending_order_idx ON einvoice_pending (store_id, seq);
ALTER TABLE einvoice_pending ENABLE ROW LEVEL SECURITY;
ALTER TABLE einvoice_pending FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON einvoice_pending USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE ALL ON einvoice_pending FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, DELETE ON einvoice_pending TO arabfy_app;
-- The worker sees, across stores, which stores have documents waiting and nothing more.
GRANT SELECT (store_id) ON einvoice_pending TO arabfy_platform;
CREATE POLICY platform_read ON einvoice_pending FOR SELECT TO arabfy_platform USING (true);

CREATE TABLE einvoice_submissions (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  unit_id uuid NOT NULL,
  icv bigint NOT NULL,
  pih text NOT NULL,
  document_kind text NOT NULL,
  document_id uuid NOT NULL,
  document_number text NOT NULL,
  -- the document's identifier on ZATCA's side
  uuid uuid NOT NULL,
  issued_at timestamptz NOT NULL,
  xml text NOT NULL,
  hash text NOT NULL,
  qr text NOT NULL,
  -- pending: still to be sent (or being retried); reported / warnings / rejected: ZATCA's answer, final
  state text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  -- a document being sent is claimed until this time, so two workers never send it together
  claimed_until timestamptz,
  last_error text NOT NULL DEFAULT '',
  http_status integer,
  -- what ZATCA said (its codes and messages), kept for the merchant to read
  answer jsonb,
  answered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, unit_id) REFERENCES einvoice_units (store_id, id),
  CONSTRAINT einvoice_submissions_icv_key UNIQUE (store_id, unit_id, icv),
  CONSTRAINT einvoice_submissions_document_key UNIQUE (store_id, document_kind, document_id),
  CONSTRAINT einvoice_submissions_uuid_key UNIQUE (uuid),
  CONSTRAINT einvoice_submissions_kind_check CHECK (document_kind IN ('invoice', 'credit_note')),
  CONSTRAINT einvoice_submissions_state_check CHECK (state IN ('pending', 'reported', 'warnings', 'rejected')),
  CONSTRAINT einvoice_submissions_icv_check CHECK (icv >= 1),
  CONSTRAINT einvoice_submissions_error_check CHECK (char_length(last_error) <= 200),
  CONSTRAINT einvoice_submissions_answer_check CHECK (answer IS NULL OR jsonb_typeof(answer) = 'object'),
  CONSTRAINT einvoice_submissions_final_check CHECK ((state = 'pending') = (answered_at IS NULL))
);
CREATE INDEX einvoice_submissions_due_idx ON einvoice_submissions (next_attempt_at) WHERE state = 'pending';
CREATE INDEX einvoice_submissions_list_idx ON einvoice_submissions (store_id, icv DESC);
ALTER TABLE einvoice_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE einvoice_submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON einvoice_submissions USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE ALL ON einvoice_submissions FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE ON einvoice_submissions TO arabfy_app;
GRANT SELECT (store_id, id, state, next_attempt_at, claimed_until) ON einvoice_submissions TO arabfy_platform;
CREATE POLICY platform_read ON einvoice_submissions FOR SELECT TO arabfy_platform USING (state = 'pending');

-- A document part A issued for a store whose unit is active waits for its place in the chain. Nothing happens for any other store.
CREATE FUNCTION einvoice_queue_document() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.einvoice_units u WHERE u.store_id = NEW.store_id AND u.state = 'active') THEN
    INSERT INTO public.einvoice_pending (store_id, document_kind, document_id, issued_at)
    VALUES (NEW.store_id, TG_ARGV[0], NEW.id, NEW.issued_at);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER invoices_einvoice_queue AFTER INSERT ON invoices FOR EACH ROW EXECUTE FUNCTION einvoice_queue_document('invoice');
CREATE TRIGGER credit_notes_einvoice_queue AFTER INSERT ON credit_notes FOR EACH ROW EXECUTE FUNCTION einvoice_queue_document('credit_note');

-- The chain. The counter of a unit moves by exactly one, and takes the hash of the document that took the number.
CREATE FUNCTION einvoice_units_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  latest public.einvoice_submissions%ROWTYPE;
BEGIN
  IF NEW.store_id <> OLD.store_id OR NEW.id <> OLD.id OR NEW.app_id <> OLD.app_id THEN
    RAISE EXCEPTION 'einvoice.unit_immutable: a unit keeps its store and its identity' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.icv <> OLD.icv THEN
    IF NEW.icv <> OLD.icv + 1 THEN
      RAISE EXCEPTION 'einvoice.counter_gap: the counter moves by one' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO latest FROM public.einvoice_submissions s WHERE s.store_id = NEW.store_id AND s.unit_id = NEW.id AND s.icv = NEW.icv;
    IF NOT FOUND OR latest.hash <> NEW.pih THEN
      RAISE EXCEPTION 'einvoice.chain_broken: the counter moves with the document that took the number, and the hash is that document''s' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.pih <> OLD.pih THEN
    RAISE EXCEPTION 'einvoice.chain_broken: the hash moves only with the counter' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER einvoice_units_guard BEFORE UPDATE ON einvoice_units FOR EACH ROW EXECUTE FUNCTION einvoice_units_guard();

-- A submission takes the next number and the hash of the one before it (or ZATCA's start); once ZATCA answered it, it is not changed.
CREATE FUNCTION einvoice_submissions_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  u public.einvoice_units%ROWTYPE;
  before_hash text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO u FROM public.einvoice_units x WHERE x.store_id = NEW.store_id AND x.id = NEW.unit_id;
    IF NOT FOUND OR NEW.icv <> u.icv + 1 THEN
      RAISE EXCEPTION 'einvoice.counter_gap: a document takes the next number of its unit' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.icv = 1 THEN
      before_hash := 'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==';
    ELSE
      SELECT s.hash INTO before_hash FROM public.einvoice_submissions s WHERE s.store_id = NEW.store_id AND s.unit_id = NEW.unit_id AND s.icv = NEW.icv - 1;
    END IF;
    IF before_hash IS NULL OR NEW.pih <> before_hash OR u.pih <> before_hash THEN
      RAISE EXCEPTION 'einvoice.chain_broken: a document carries the hash of the one before it' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.store_id <> OLD.store_id OR NEW.id <> OLD.id OR NEW.unit_id <> OLD.unit_id OR NEW.icv <> OLD.icv OR NEW.pih <> OLD.pih
     OR NEW.document_kind <> OLD.document_kind OR NEW.document_id <> OLD.document_id OR NEW.document_number <> OLD.document_number
     OR NEW.uuid <> OLD.uuid OR NEW.issued_at <> OLD.issued_at OR NEW.xml <> OLD.xml OR NEW.hash <> OLD.hash OR NEW.qr <> OLD.qr OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'einvoice.submission_immutable: a signed document is never changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.state <> 'pending' THEN
    RAISE EXCEPTION 'einvoice.answer_final: ZATCA''s answer to a document is final' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER einvoice_submissions_guard BEFORE INSERT OR UPDATE ON einvoice_submissions FOR EACH ROW EXECUTE FUNCTION einvoice_submissions_guard();
CREATE FUNCTION einvoice_submissions_never_removed() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'einvoice.submission_immutable: a signed document is never removed' USING ERRCODE = 'check_violation';
END
$$;
CREATE TRIGGER einvoice_submissions_no_delete BEFORE DELETE ON einvoice_submissions FOR EACH ROW EXECUTE FUNCTION einvoice_submissions_never_removed();
CREATE TRIGGER einvoice_submissions_no_truncate BEFORE TRUNCATE ON einvoice_submissions FOR EACH STATEMENT EXECUTE FUNCTION einvoice_submissions_never_removed();
