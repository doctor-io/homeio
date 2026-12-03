-- Desktop tiles that only open an address (issue #76).
CREATE TABLE IF NOT EXISTS "desktop_links" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"icon_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
