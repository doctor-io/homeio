-- Private, opt-in, bounded history of local Files text-editor saves.
CREATE TABLE IF NOT EXISTS "file_history_preferences" (
  "user_id" text PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "settings" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "file_versions" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "path" text NOT NULL,
  "captured_at" timestamp with time zone DEFAULT now() NOT NULL,
  "size_bytes" integer NOT NULL CHECK ("size_bytes" BETWEEN 0 AND 131072),
  "stored_bytes" integer NOT NULL CHECK ("stored_bytes" > 0),
  "digest" text NOT NULL,
  "payload" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "file_versions_user_path_time_idx" ON "file_versions" ("user_id", "path", "captured_at" DESC);
