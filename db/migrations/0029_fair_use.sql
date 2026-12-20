-- m8 fair use (spec 16): the shared counter behind the per-store request cap, the per-address
-- caps on heavy routes and the public page's abuse limits. Runs as arabfy_migrator.
-- Backward-compatible by construction (spec section 6): one new table.
--
-- One row per key and fixed window: `key` names what is counted ("store:<id>", "ip:search:<address>"),
-- `window_start` is the window's first millisecond (epoch), `window_ms` its length, `hits` the total
-- over every process. Each process writes once a second (a batched upsert), so the table takes a few
-- statements a second whatever the traffic, and rows older than a minute past their window are swept.
--
-- UNLOGGED on purpose: these are counters of the last minutes. Writing them to the WAL would
-- cost the log (and its archive, spec 16) a record per flush for numbers nobody needs back; after a
-- crash the table is empty, which only gives every caller a fresh window.
--
-- A PLATFORM table: it names no store, so it has no store_id and no RLS; keys hold an address or a
-- store id, never a name, phone or e-mail. The application role alone writes it (the platform role
-- has no grant at all).
CREATE UNLOGGED TABLE fair_use_hits (
  key text NOT NULL,
  window_start bigint NOT NULL,
  window_ms integer NOT NULL,
  hits bigint NOT NULL,
  PRIMARY KEY (key, window_start),
  CONSTRAINT fair_use_hits_key_check CHECK (char_length(key) BETWEEN 1 AND 200),
  CONSTRAINT fair_use_hits_window_check CHECK (window_ms > 0),
  CONSTRAINT fair_use_hits_hits_check CHECK (hits >= 0)
);

-- The sweep deletes by window end.
CREATE INDEX fair_use_hits_ended_idx ON fair_use_hits ((window_start + window_ms));

REVOKE ALL ON fair_use_hits FROM arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE, DELETE ON fair_use_hits TO arabfy_app;
