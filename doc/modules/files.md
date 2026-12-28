# File Manager

## Purpose

The file manager browses `FILES_ROOT`, reads and writes text files, streams uploads/downloads, extracts archives, creates folders, copies/moves/renames entries, manages stars and trash, mounts SMB shares, exports local folders, shows USB drives, and integrates Google Drive accounts.

## Locations

- Server-side: `lib/server/modules/files/`
- Client-side: `modules/files/`
- Routes: `app/api/v1/files/`

## Key Files

| File | Role |
|---|---|
| `lib/server/modules/files/service.ts` | Main filesystem service and `FileServiceError` |
| `lib/server/modules/files/path-resolver.ts` | `resolvePathWithinFilesRoot()` path jail |
| `lib/server/modules/files/trash-service.ts` | Trash move/restore/delete |
| `lib/server/modules/files/network-storage.ts` | SMB mount/discovery |
| `lib/server/modules/files/local-sharing.ts` | Local folder sharing |
| `lib/server/modules/files/usb-storage.ts` | USB drive list/mount/unmount/eject |
| `lib/server/modules/files/google-drive.ts` | Google Drive token/connections |
| `lib/server/modules/files/google-drive-api.ts` | Google Drive file API operations |
| `lib/server/modules/files/google-oauth-config.ts` | Google OAuth client credential settings |
| `services/upload-server/main.go` | Bare-metal upload sidecar for direct-to-disk uploads |
| `modules/files/components/manager/file-manager.tsx` | Main file manager container |
| `modules/files/components/panels/google-drive-panel.tsx` | Google Drive browser panel |
| `modules/files/components/dialogs/file-manager-dialogs.tsx` | File manager modal dialogs, including upload progress |
| `modules/files/components/manager/file-manager-state.ts` | Reducer state shape |
| `modules/files/hooks/files-api.ts` | Fetch/XHR helpers, including abortable upload |
| `modules/files/hooks/useFiles.ts` | Main file query/mutation hook |

## Public API

- Server: `listDirectory()`, `readFileForViewer()`, `writeTextFile()`, `uploadFiles()`, `pasteEntry()`, `renameEntry()`, `toggleStarEntry()`, `searchFiles()`, `unzipEntry()`
- Client hooks: `useFiles()`, `useNetworkShares()`, `useLocalFolderShares()`, `useTrashActions()`, `useUsbDrives()`, `useGoogleDrive()`, `useGoogleDriveFiles()`, `useUnzipFile()`
- Components: `FileManager`, `FileManagerSidebar`, `FileManagerToolbar`, `FileManagerView`

## Contracts

- `lib/shared/contracts/files.ts`
- `lib/shared/contracts/usb.ts`
- `lib/shared/contracts/google-drive.ts`

## Database Tables

- `files_network_shares`
- `files_local_shares`
- `files_google_drive_tokens`
- `files_trash_entries`
- `file_history_preferences`
- `file_versions`

## API Routes Owned

- `GET /api/v1/files`
- `GET /api/v1/files/root`
- `GET/PUT /api/v1/files/content`
- `GET /api/v1/files/history`
- `GET/PUT /api/v1/files/history/preferences`
- `GET /api/v1/files/history/version`
- `POST /api/v1/files/history/restore`
- `GET /api/v1/files/asset`
- `GET /api/v1/files/download`
- `POST /api/v1/files/upload`
- `GET/POST/DELETE /api/v1/files/upload/resume`
- `POST /api/v1/files/ops`
- `GET /api/v1/files/search`
- `GET /api/v1/files/starred`
- `GET /api/v1/files/zip`
- `POST /api/v1/files/trash/*`
- `GET/POST/DELETE /api/v1/files/network/shares*`
- `GET/POST /api/v1/files/network/discover/*`
- `GET/POST/DELETE /api/v1/files/shared/folders*`
- `GET /api/v1/files/usb`
- `GET /api/v1/files/usb/stream`
- `POST /api/v1/files/usb/[driveId]/mount|unmount|eject`
- `GET/POST/PATCH/DELETE /api/v1/files/google-drive/*`
- `GET/PUT/DELETE /api/v1/settings/google-oauth`

## Optional file version history

In Files, right-click a supported text file and choose **Version history**. Open
**Version history settings** from the history panel, or **Version history** in the Files "Sort and view" menu. History is
disabled by default and applies only to future local text-editor saves in selected
personal folders (Documents, Downloads, Media and Pictures). It supports
UTF-8 .txt, .md, .csv, .json, .yaml and .yml files up to 128 KiB. Uploads, external
edits, moves, copies, network/removable shares, hidden paths and binaries are
not tracked. History belongs to each authenticated account and is keyed by the
file's path; it does not follow renames.

The default is 2 MiB of charged storage, seven days and three previous versions
per file. Users can choose 1–8 MiB, 1–30 days and 1–10 versions. The installation
has a combined 16 MiB logical budget and 512-entry ceiling. Versions store
compressed text and bounded metadata in PostgreSQL, not separate backup
archives. Database pages, indexes and WAL add overhead; deleted rows make space
reusable but do not necessarily shrink the physical database. Expiration and
quota pruning run when history is accessed, edited or configured, not via a
background scan. Turning history off or reducing retention requires confirmation
and removes affected versions. New Homeio database backups omit retained version
contents while keeping the schema and preferences; external database backups
are not affected.

Preview or download a retained version, or explicitly confirm restoration.
The current content is retained first (subject to limits), then the file is
written through its existing inode with stale-file checks, preserving ownership,
permissions and extended metadata. If writing fails, Homeio attempts to restore
the original bytes; the retained version can still be downloaded even if the
filesystem refuses rollback. A write is not a filesystem transaction. If
retention fails, the original file is not modified. This is not disaster recovery.

## Known Issues

- `lib/server/modules/files/service.ts` is very large.
- `modules/files/components/manager/file-manager-state.ts` has a large state shape.
- File routes are protected by `requireApiSession()`; path jailing remains the main filesystem safety control.
- Large uploads are stream-parsed by the Next route with `busboy`; bare-metal installs also build the Go upload sidecar at `services/upload-server/main.go`.
- `uploadFilesToPath()` sends files under 4 MB together, in requests of up to 1 GB. From 4 MB a file goes alone, in 8 MB pieces, through `/api/v1/files/upload/resume` (`lib/server/modules/files/resumable-upload.ts`), on Docker and bare metal alike: after a cut it goes on from the last byte that arrived. The unfinished file is `.homeio-upload-<id>` beside its destination; `<stacks>/.uploads/<id>` notes where, and the next big upload removes those untouched for a week.
- The small-file requests are not retried: the Go sidecar writes under the final name, so a second request could skip a file the first one is about to delete.
- The room for an upload comes from the open folder's own disk (`disk` in the listing, `lib/server/modules/files/disk-room.ts`), not from the system metrics, which only know the data disk.
- Upload progress is shown in `UploadProgressDialog`; closing the dialog cancels the active XHR through an `AbortController`.
- Google Drive needs Settings → Integrations OAuth credentials before the connect flow can start.

## How To Extend

To add a new file operation:

1. Add request/response types in `lib/shared/contracts/files.ts`.
2. Add server logic to `lib/server/modules/files/service.ts` or a focused file in `lib/server/modules/files/`.
3. Use `resolvePathWithinFilesRoot()` for any host path.
4. Add a route under `app/api/v1/files/`.
5. Add query/mutation support in `modules/files/hooks/files-api.ts` and `useFiles.ts`.
6. Wire UI in `modules/files/components/manager/` or `modules/files/components/dialogs/`.
7. For upload changes, preserve `AbortSignal` cancellation in `uploadFilesToPath()` and avoid reintroducing full-body buffering.
8. For Google Drive changes, update `lib/shared/contracts/google-drive.ts`, query keys, and the Drive panel/hooks together.
9. Add server and route tests.
