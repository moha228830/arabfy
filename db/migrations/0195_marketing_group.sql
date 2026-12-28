-- Spec 18.14 to 18.16 (m27): the staff group that runs the store's marketing. Runs as arabfy_migrator. Adds only.
-- The two checks that list the groups take one more word, under their own names (as 0160 did for `reports`).
ALTER TABLE store_members DROP CONSTRAINT store_members_groups_check,
  ADD CONSTRAINT store_members_groups_check CHECK (staff_groups <@ ARRAY['catalog', 'orders', 'content', 'theme', 'settings', 'reports', 'marketing']::text[] AND store_groups_distinct(staff_groups));
ALTER TABLE store_invites DROP CONSTRAINT store_invites_groups_check,
  ADD CONSTRAINT store_invites_groups_check CHECK (staff_groups <@ ARRAY['catalog', 'orders', 'content', 'theme', 'settings', 'reports', 'marketing']::text[] AND store_groups_distinct(staff_groups));
