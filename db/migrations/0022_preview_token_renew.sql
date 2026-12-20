-- A preview address stays the same while the merchant works (spec 13.3): every /state asks
-- for its token to be kept alive. The token's store, version and hash never change; only the
-- time it is good until does, so that one column is the one UPDATE the app role is given.
GRANT UPDATE (expires_at) ON preview_tokens TO arabfy_app;
