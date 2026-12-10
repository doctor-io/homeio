-- Settings › Network › Domains and certificates: [{ domain, target, status, step, expiresAt, error }].
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "domains_json" jsonb DEFAULT '[]'::jsonb NOT NULL;
