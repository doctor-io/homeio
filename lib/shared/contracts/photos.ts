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

export type PhotoAlbum = { id: string; name: string; count: number; coverPhotoId: string | null; createdAt: string };
