-- SEC-16: the admin's second-step secret is kept sealed (src/kernel/secrets, AES-256-GCM, bound to the account) instead of as
-- base32 text. Runs as arabfy_migrator. Expand only (spec section 6): two columns are added and the old one stays, so the
-- version still running reads and writes its own column until it is gone.
--
--   secret_envelope  `v1:<key id>:<iv>:<ciphertext and tag>`; the program reads and writes only this
--   secret_key_id    the key that sealed it, so a rotation finds what to move
--   secret           DEPRECATED plain text. NULL once the data step (rotate-cli) has sealed the row. A later `-- contract:`
--                    migration drops it when no running version uses it.
ALTER TABLE admin_mfa ADD COLUMN secret_envelope text;
ALTER TABLE admin_mfa ADD COLUMN secret_key_id text;
ALTER TABLE admin_mfa ALTER COLUMN secret DROP NOT NULL;
ALTER TABLE admin_mfa ADD CONSTRAINT admin_mfa_sealed_check CHECK (
  NOT (secret IS NULL AND secret_envelope IS NULL)
  AND (secret_envelope IS NULL) = (secret_key_id IS NULL)
  AND (secret_envelope IS NULL OR secret_envelope LIKE 'v1:' || secret_key_id || ':%')
);
COMMENT ON COLUMN admin_mfa.secret IS 'DEPRECATED plain text; sealed into secret_envelope by the data step, to be dropped by a later contract migration';
GRANT UPDATE (secret_envelope, secret_key_id) ON admin_mfa TO arabfy_app;
