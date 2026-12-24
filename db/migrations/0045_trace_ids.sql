-- m17 scale-out (spec 18.1, OBS-3): the trace id of the request that caused an event, kept with the event and with the
-- mail it leads to, so one id follows the work from the request to the consumer and on to the provider call and its log
-- line. Runs as arabfy_migrator. Backward-compatible by construction (spec section 6): two nullable columns, nothing
-- renamed or dropped; an event written by the version still running has none, and its consumer simply runs without one.
--
--   trace_id   the request id (at most 200 characters, set by the program from `x-request-id` or generated); never a person
ALTER TABLE outbox_events ADD COLUMN trace_id text;
ALTER TABLE notification_mails ADD COLUMN trace_id text;
