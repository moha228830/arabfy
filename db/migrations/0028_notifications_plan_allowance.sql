-- m7 (spec 14): the merchant is told, by mail and in the panel, when the store reaches 80% and 100% of the
-- monthly order allowance (the event `plan.allowance_reached`, written by the database in the order that
-- crossed it, migration 0025). Runs as arabfy_migrator. Backward-compatible by construction (spec 6): the two
-- checks only admit one more kind; no row, column or grant changes, and the code before this migration never
-- writes the new kind.
ALTER TABLE notification_mails DROP CONSTRAINT notification_mails_kind_check;
ALTER TABLE notification_mails ADD CONSTRAINT notification_mails_kind_check
  CHECK (kind IN ('new_order', 'reminder_1h', 'reminder_12h', 'order_confirmed', 'order_updated', 'plan_allowance'));

ALTER TABLE panel_notifications DROP CONSTRAINT panel_notifications_kind_check;
ALTER TABLE panel_notifications ADD CONSTRAINT panel_notifications_kind_check
  CHECK (kind IN ('new_order', 'build_result', 'low_stock', 'overdue_order', 'plan_allowance'));
