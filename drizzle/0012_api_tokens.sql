-- API tokens were removed before v2.0 shipped (no Home Assistant component
-- uses them yet). The migration keeps its slot in the journal and now drops
-- the table from development and demo databases that created it. Every boot
-- replays all migrations, so this stays a no-op on a fresh database.
DROP TABLE IF EXISTS "api_tokens";
