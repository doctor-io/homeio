-- What a notification is about, so a phone can choose which ones to push:
-- apps, security, maintenance (tasks, overnight updates), or other.
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "category" text DEFAULT 'other' NOT NULL;
