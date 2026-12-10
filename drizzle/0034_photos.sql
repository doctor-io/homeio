-- The Photos app: an index of the pictures under the Files root's Pictures
-- folder (path relative to the Files root), and albums.
CREATE TABLE IF NOT EXISTS "photos" (
  "id" text PRIMARY KEY NOT NULL,
  "path" text NOT NULL,
  "size_bytes" bigint NOT NULL,
  "mtime" timestamp with time zone NOT NULL,
  "taken_at" timestamp with time zone NOT NULL,
  "width" integer,
  "height" integer,
  "is_video" boolean DEFAULT false NOT NULL,
  "lat" double precision,
  "lon" double precision,
  "place" text,
  "camera" text,
  "exposure" text,
  "favorite" boolean DEFAULT false NOT NULL,
  "has_thumb" boolean DEFAULT false NOT NULL,
  "indexed_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "photos_path_idx" ON "photos" ("path");
CREATE INDEX IF NOT EXISTS "photos_taken_at_idx" ON "photos" ("taken_at");
CREATE TABLE IF NOT EXISTS "photo_albums" (
  "id" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "cover_photo_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "photo_album_items" (
  "album_id" text NOT NULL REFERENCES "photo_albums"("id") ON DELETE CASCADE,
  "photo_id" text NOT NULL REFERENCES "photos"("id") ON DELETE CASCADE,
  "added_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("album_id", "photo_id")
);
