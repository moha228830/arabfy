-- m26 part B (spec 18.13): the activity log reads one store's lines newest first
-- by the key (created_at, id), with no OFFSET. The second index serves the «who»
-- filter.
CREATE INDEX audit_log_activity_idx ON audit_log (store_id, created_at DESC, id DESC);
CREATE INDEX audit_log_activity_actor_idx ON audit_log (store_id, actor_id, created_at DESC, id DESC);
