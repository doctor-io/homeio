-- Built-in WireGuard VPN: settings and peers, with every private key sealed like the other secrets.
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "vpn_json" jsonb DEFAULT '{}'::jsonb NOT NULL;
