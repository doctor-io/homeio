-- Public links to one file: anyone with the token can open it until it expires
-- or is stopped. One link per file.
CREATE TABLE IF NOT EXISTS "file_share_links" (
	"token" text PRIMARY KEY NOT NULL,
	"path" text NOT NULL,
	"expires_at" timestamp with time zone,
	"password_hash" text,
	"allow_download" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "file_share_links_path_idx" ON "file_share_links" USING btree ("path");
