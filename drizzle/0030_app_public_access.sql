-- Who can open an app published through the tunnel, and how many requests a
-- minute one address may send it. "signed-in" routes it through Homeio, which
-- asks for a Homeio sign-in first. Existing exposures stay open as they were.
ALTER TABLE "app_stacks" ADD COLUMN IF NOT EXISTS "public_access" text DEFAULT 'anyone' NOT NULL;
ALTER TABLE "app_stacks" ADD COLUMN IF NOT EXISTS "public_rate_limit" integer;
