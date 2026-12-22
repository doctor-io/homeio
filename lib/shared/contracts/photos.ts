/** One picture or video of the Photos library. `path` is relative to the Files root. */
export type PhotoItem = {
  id: string;
  path: string;
  name: string;
  takenAt: string;
  width: number | null;
  height: number | null;
  isVideo: boolean;
  favorite: boolean;
  place: string | null;
  lat: number | null;
  lon: number | null;
  camera: string | null;
  exposure: string | null;
  sizeBytes: number;
  hasThumb: boolean;
  /** A 720p copy is ready, for the viewer to play instead of the original. */
  hasLightVideo: boolean;
};

export type PhotoLibraryStatus = {
  photos: number;
  videos: number;
  favorites: number;
  scanning: boolean;
  /** Progress of the scan running, files read of files changed. */
  done: number;
  total: number;
  lastScanAt: string | null;
};

/** Faces and search: on or off, and how far the photo model has got. */
export type PhotoSmartStatus = {
  enabled: boolean;
  model: "absent" | "starting" | "ready" | "stopped";
  done: number;
  total: number;
  working: boolean;
  error: string | null;
};

export type PhotoPerson = { id: string; name: string | null; hidden: boolean; coverFaceId: string | null; count: number };

export type PhotoAlbum ={ id: string; name: string; count: number; coverPhotoId: string | null; createdAt: string };
