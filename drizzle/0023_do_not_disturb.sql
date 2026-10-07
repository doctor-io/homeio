-- Do not disturb: notifications still land in the panel, but nothing reaches
-- the phone and the taskbar shows no count.
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "do_not_disturb" boolean DEFAULT false NOT NULL;
