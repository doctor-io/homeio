-- Photos: faces and search by content. Vectors come from the photo model
-- (Immich's machine-learning container, run by Homeio when turned on).
ALTER TABLE "photos" ADD COLUMN IF NOT EXISTS "ml_done" boolean DEFAULT false NOT NULL;
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "photos_ml_enabled" boolean DEFAULT false NOT NULL;
CREATE TABLE IF NOT EXISTS "photo_embeddings" (
  "photo_id" text PRIMARY KEY NOT NULL REFERENCES "photos"("id") ON DELETE CASCADE,
  "clip" real[] NOT NULL
);
CREATE TABLE IF NOT EXISTS "photo_people" (
  "id" text PRIMARY KEY NOT NULL,
  "name" text,
  "hidden" boolean DEFAULT false NOT NULL,
  "cover_face_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "photo_faces" (
  "id" text PRIMARY KEY NOT NULL,
  "photo_id" text NOT NULL REFERENCES "photos"("id") ON DELETE CASCADE,
  "person_id" text REFERENCES "photo_people"("id") ON DELETE SET NULL,
  "x1" real NOT NULL,
  "y1" real NOT NULL,
  "x2" real NOT NULL,
  "y2" real NOT NULL,
  "score" real NOT NULL,
  "embedding" real[] NOT NULL
);
CREATE INDEX IF NOT EXISTS "photo_faces_person_idx" ON "photo_faces" ("person_id");
CREATE INDEX IF NOT EXISTS "photo_faces_photo_idx" ON "photo_faces" ("photo_id");
