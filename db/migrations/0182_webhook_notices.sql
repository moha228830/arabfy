-- m26 part A (spec 18.12, WHK-8): the owner is told, by mail and in the panel, when an endpoint is switched off after
-- repeated failures (the event `webhook.endpoint_disabled`). Runs as arabfy_migrator. The two checks only admit one more
-- kind; the code before this migration never writes it.
ALTER TABLE notification_mails DROP CONSTRAINT notification_mails_kind_check;
ALTER TABLE notification_mails ADD CONSTRAINT notification_mails_kind_check
  CHECK (kind IN ('new_order', 'reminder_1h', 'reminder_12h', 'order_confirmed', 'order_updated', 'plan_allowance', 'webhook_disabled'));

ALTER TABLE panel_notifications DROP CONSTRAINT panel_notifications_kind_check;
ALTER TABLE panel_notifications ADD CONSTRAINT panel_notifications_kind_check
  CHECK (kind IN ('new_order', 'build_result', 'low_stock', 'overdue_order', 'plan_allowance', 'webhook_disabled'));
