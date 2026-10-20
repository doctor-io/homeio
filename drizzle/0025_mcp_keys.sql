-- AI assistants (MCP): keys an assistant presents to read this server, and
-- what each one looked at. Only a hash of a key is kept.
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "mcp_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"key_hash" text NOT NULL,
	"key_hint" text NOT NULL,
	"scope" text DEFAULT 'read' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "mcp_keys_hash_idx" ON "mcp_keys" USING btree ("key_hash");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mcp_activity" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"key_id" text NOT NULL REFERENCES "mcp_keys"("id") ON DELETE CASCADE,
	"tool" text NOT NULL,
	"detail" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_activity_at_idx" ON "mcp_activity" USING btree ("at");
