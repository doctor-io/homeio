-- Where each app keeps its data, fixed when it is installed. Empty for apps
-- installed before this, which live under STORE_APP_DATA_ROOT.
ALTER TABLE "app_stacks" ADD COLUMN IF NOT EXISTS "app_data_root" text;
