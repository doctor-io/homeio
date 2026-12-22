export type FileServiceErrorCode =
  | "invalid_path"
  | "path_outside_root"
  | "not_found"
  | "not_a_file"
  | "not_a_directory"
  | "hidden_blocked"
  | "symlink_blocked"
  | "permission_denied"
  | "operation_conflict"
  | "container_not_found"
  | "unsupported_file"
  | "payload_too_large"
  | "write_conflict"
  | "share_exists"
  | "share_not_found"
  | "mount_failed"
  | "unmount_failed"
  | "trash_meta_missing"
  | "destination_exists"
  | "no_space"
  | "internal_error";

export type FileEntryType = "folder" | "file";

export type FileReadMode =
  | "text"
  | "image"
  | "pdf"
  | "video"
  | "audio"
  | "binary_unsupported"
  | "too_large";

export type FileListEntry = {
  name: string;
  path: string;
  type: FileEntryType;
  ext: string | null;
  sizeBytes: number | null;
  modifiedAt: string;
  mtimeMs: number;
  /** Only present for entries inside Trash */
  trashOriginalPath?: string;
  /** Only present for entries inside Trash (ISO string) */
  trashDeletedAt?: string;
};

/** The disk a folder is on, which may not be the data disk. */
export type FolderDisk = {
  /** Null when the disk doesn't say. */
  freeBytes: number | null;
  onDataDisk: boolean;
};

export type FileListResponse = {
  root: string;
  cwd: string;
  entries: FileListEntry[];
  /** Listings only, not search; missing when the disk can't be read. */
  disk?: FolderDisk;
  /**
   * Set by searchFiles when traversal stopped early because the
   * configured deadline was hit. Results may be incomplete.
   */
  truncated?: boolean;
};

export type FileRootResponse = {
  rootPath: string;
  effectiveUid: number | null;
  effectiveGid: number | null;
  writable: boolean;
};

export type FileReadResponse = {
  root: string;
  path: string;
  name: string;
  ext: string | null;
  mode: FileReadMode;
  mimeType: string | null;
  sizeBytes: number;
  modifiedAt: string;
  mtimeMs: number;
  content: string | null;
};

export type FileWriteRequest = {
  path: string;
  content: string;
  expectedMtimeMs?: number;
};

export type FileWriteResponse = {
  root: string;
  path: string;
  sizeBytes: number;
  modifiedAt: string;
  mtimeMs: number;
};

export type FileUploadResult = {
  name: string;
  path: string;
  sizeBytes: number;
};

/** A file sent in pieces: the bytes already here, and how it ended once whole. */
export type ResumableUploadState = {
  received: number;
  result?: "uploaded" | "skipped";
};

export type FileUploadResponse = {
  uploaded: FileUploadResult[];
  skipped: string[];
};

export type FileCreateRequest = {
  parentPath: string;
  name: string;
};

export type FileCreateResponse = {
  root: string;
  path: string;
  type: FileEntryType;
};

export type FileRenameRequest = {
  path: string;
  newName: string;
};

export type FileRenameResponse = {
  root: string;
  oldPath: string;
  path: string;
  type: FileEntryType;
};

export type FileInfoResponse = {
  root: string;
  path: string;
  absolutePath: string;
  name: string;
  type: FileEntryType;
  ext: string | null;
  sizeBytes: number;
  modifiedAt: string;
  createdAt: string;
  permissions: string;
};

export type FilePasteOperation = "copy" | "move";

export type FilePasteCollision = "replace" | "keep-both" | "skip";

export type FilePasteRequest = {
  sourcePath: string;
  destinationPath: string;
  operation: FilePasteOperation;
  collision?: FilePasteCollision;
};

export type FilePasteResponse = {
  root: string;
  path: string;
  type: FileEntryType;
};

export type NetworkShare = {
  id: string;
  host: string;
  share: string;
  username: string;
  mountPath: string;
};

export type NetworkShareStatus = NetworkShare & {
  isMounted: boolean;
};

export type CreateNetworkShareRequest = {
  host: string;
  share: string;
  username: string;
  password: string;
};

export type LocalFolderShareStatus = {
  id: string;
  shareName: string;
  sourcePath: string;
  sharedPath: string;
  isMounted: boolean;
  isExported: boolean;
};

export type CreateLocalFolderShareRequest = {
  path: string;
  name?: string;
};

export type DiscoverServersResponse = {
  servers: string[];
};

export type DiscoverSharesRequest = {
  host: string;
  username: string;
  password: string;
};

export type DiscoverSharesResponse = {
  shares: string[];
};

export type TrashMoveRequest = {
  path: string;
};

export type TrashMoveResponse = {
  trashPath: string;
  originalPath: string;
};

export type TrashRestoreRequest = {
  path: string;
  collision?: "keep-both" | "replace" | "fail";
};

export type TrashRestoreResponse = {
  restoredPath: string;
  sourceTrashPath: string;
};

export type TrashDeleteRequest = {
  path: string;
};

/** "Free up space": what can go safely, and the biggest files for the owner to judge. */
export type CleanupSummary = {
  trash: { count: number; bytes: number | null };
  /** Files in Downloads not changed for 30 days. */
  oldDownloads: { count: number; bytes: number };
  /** Docker images no container uses; null when Docker can't be asked. */
  unusedImages: { bytes: number } | null;
  biggest: { path: string; bytes: number }[];
};

export type CleanupRequest = { trash?: boolean; oldDownloads?: boolean; unusedImages?: boolean };

export type CleanupResult = { done: ("trash" | "oldDownloads" | "unusedImages")[] };

export type TrashSummaryResponse = {
  /** Items at the top of the Trash, as listed. */
  itemCount: number;
  /** Total size, or null when the Trash is too large to add up quickly. */
  totalBytes: number | null;
};

export type TrashEmptyResponse = {
  deletedCount: number;
};

export type FileUnzipResponse = {
  destinationPath: string;
};

/** A public link to one file, as its owner sees it. */
export type FileShareLink = {
  token: string;
  path: string;
  expiresAt: string | null;
  hasPassword: boolean;
  allowDownload: boolean;
  createdAt: string;
};

export type SaveFileShareLinkRequest = {
  path: string;
  /** null: never expires; undefined keeps the current end. */
  expiresInDays?: number | null;
  /** undefined keeps the password, null removes it. */
  password?: string | null;
  allowDownload: boolean;
};
