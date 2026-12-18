-- The folders each person keeps under Favorites in the Files sidebar, in their order. No row: the default list.
CREATE TABLE IF NOT EXISTS "files_favorites" (
	"user_id" text PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"paths" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Favorites replace stars, which had no place left in the app to show them.
DROP TABLE IF EXISTS "files_starred_paths";
