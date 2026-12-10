-- The lock screen, held on the server so clearing the browser cannot skip it (QA 2.0 #5).
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "locked_at" timestamp with time zone;
