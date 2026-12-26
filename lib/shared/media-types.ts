// The one list of what Files shows as a picture, a video or a sound, for the
// server and the screens alike: with two lists, one said "image" and the other
// "no viewer".

export const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
};

export const VIDEO_MIME_BY_EXTENSION: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  ogv: "video/ogg",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  m4v: "video/mp4",
};

export const AUDIO_MIME_BY_EXTENSION: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  flac: "audio/flac",
  aac: "audio/aac",
  m4a: "audio/mp4",
  opus: "audio/opus",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  weba: "audio/webm",
};

export const IMAGE_EXTS = new Set(Object.keys(IMAGE_MIME_BY_EXTENSION));
export const VIDEO_EXTS = new Set(Object.keys(VIDEO_MIME_BY_EXTENSION));
export const AUDIO_EXTS = new Set(Object.keys(AUDIO_MIME_BY_EXTENSION));

/** An iPhone's photos: no browser but Safari shows them, so they are sent as WebP. */
export const isHeic = (name: string) => /\.(heic|heif)$/i.test(name);
