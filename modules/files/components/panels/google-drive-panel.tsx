"use client";

import { useRef, useState } from "react";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import {
  useGoogleDriveFiles,
  useGoogleDriveDeleteFile,
  useGoogleDriveCreateFolder,
  useGoogleDriveUpload,
  useGoogleDriveAbout,
  useGoogleDriveCopy,
  buildDriveDownloadUrl,
} from "@/modules/files/hooks/useGoogleDriveFiles";
import { toast } from "sonner";
import type { DriveFileEntry } from "@/lib/shared/contracts/google-drive";
import { formatFileSize, formatShortDate } from "@/modules/files/components/file-manager-presenters";

// "Google Drive in Files" from the canvas: the Drive as a place, folders as
// cards and files in a list. Files are fetched when opened, never synced.
import {
  Download,
  ExternalLink,
  HardDriveDownload,
  File,
  FolderPlus,
  Loader2,
  Trash2,
  Upload,
} from "@/components/icons/platform-icons";

type NavEntry = { id: string; name: string };

type Props = {
  connectionId: string;
  accountEmail: string;
  /** Opens the Google Drive dialog: add or disconnect accounts. */
  onManageAccounts: () => void;
};

function formatSize(bytes: number | null): string {
  return bytes == null ? "" : formatFileSize(bytes);
}

function formatDate(iso: string | null): string {
  return iso ? formatShortDate(new Date(iso)) : "";
}

function isGoogleNative(mimeType: string): boolean {
  return mimeType.startsWith("application/vnd.google-apps.");
}

export function GoogleDrivePanel({ connectionId, accountEmail, onManageAccounts }: Props) {
  const [navStack, setNavStack] = useState<NavEntry[]>([{ id: "root", name: "My Drive" }]);
  const [newFolderName, setNewFolderName] = useState("");
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<DriveFileEntry | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  const current = navStack[navStack.length - 1];
  const folderId = current.id;

  const browseQuery = useGoogleDriveFiles(connectionId, folderId);
  const deleteFile = useGoogleDriveDeleteFile(connectionId, folderId);
  const createFolder = useGoogleDriveCreateFolder(connectionId, folderId);
  const uploadFiles = useGoogleDriveUpload(connectionId, folderId);
  const about = useGoogleDriveAbout(connectionId);
  const copy = useGoogleDriveCopy(connectionId);
  // "Shared with me" and "Recent" are lists, not folders: nothing is created or uploaded there.
  const inView = folderId === "shared" || folderId === "recent";

  function copyToServer(entry: DriveFileEntry) {
    copy.mutate(entry.id, {
      onSuccess: () => toast(`Copying “${entry.name}” to Downloads. A notification says when it’s done.`),
      onError: (error) => toast.error(error instanceof Error ? error.message : "The copy didn’t start"),
    });
  }

  function navigateInto(entry: DriveFileEntry) {
    setNavStack((prev) => [...prev, { id: entry.id, name: entry.name }]);
  }

  function navigateTo(index: number) {
    setNavStack((prev) => prev.slice(0, index + 1));
  }

  function handleUpload(files: FileList | null) {
    if (!files || files.length === 0) return;
    void uploadFiles.mutate({ files: Array.from(files) });
  }

  function handleCreateFolder() {
    const name = newFolderName.trim();
    if (!name) return;
    createFolder.mutate(
      { parentId: folderId, name },
      {
        onSuccess: () => {
          setNewFolderName("");
          setShowNewFolder(false);
        },
      },
    );
  }

  function handleDelete(entry: DriveFileEntry) {
    deleteFile.mutate(entry.id, { onSuccess: () => setDeleteConfirm(null) });
  }

  const entries = browseQuery.data?.entries ?? [];
  const folders = entries.filter((entry) => entry.isFolder);
  const files = entries.filter((entry) => !entry.isFolder);
  const round =
    "flex size-11 shrink-0 items-center justify-center rounded-full bg-surface text-fg shadow-[var(--shadow-hairline)] transition-colors hover:bg-surface-2";

  return (
    <div className="relative flex h-full flex-col overflow-hidden font-sans text-fg">
      <div className="flex shrink-0 items-end gap-2.5 px-[22px] pt-[22px] pb-1">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {navStack.length > 1 ? (
            <nav aria-label="Drive path" className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-fg-2">
              {navStack.slice(0, -1).map((segment, index) => (
                <span key={segment.id} className="flex min-w-0 items-center gap-1.5">
                  {index > 0 ? <span aria-hidden="true">›</span> : null}
                  <button type="button" onClick={() => navigateTo(index)} className="max-w-40 truncate hover:text-fg hover:underline">
                    {index === 0 ? "Google Drive" : segment.name}
                  </button>
                </span>
              ))}
            </nav>
          ) : null}
          <h1 className="truncate text-[32px] leading-tight font-extrabold tracking-[-0.02em]">
            {navStack.length > 1 ? current.name : "Google Drive"}
          </h1>
          <span className="flex min-w-0 items-center gap-2 text-sm font-semibold text-fg-2">
            <span className="truncate">
              {about.data
                ? `${about.data.name ? `${about.data.name}’s Drive` : accountEmail} · ${formatFileSize(about.data.usedBytes)}${
                    about.data.limitBytes ? ` of ${formatFileSize(about.data.limitBytes)}` : ""
                  } used`
                : accountEmail}
            </span>
            <span aria-hidden="true">·</span>
            <button type="button" onClick={onManageAccounts} className="shrink-0 text-link hover:underline">
              Manage accounts
            </button>
          </span>
        </div>
        <span className="hidden h-9 shrink-0 items-center gap-2 self-center rounded-full bg-surface px-3 text-[13px] font-bold text-fg-2 shadow-[var(--shadow-hairline)] @3xl/files:flex">
          <HomeioIcon name="cloud-on-demand" size={18} />
          Opened on demand, not synced
        </span>
        {inView ? null : (
        <>
        <button type="button" onClick={() => setShowNewFolder((value) => !value)} aria-label="New folder" title="New folder" className={round}>
          <FolderPlus className="size-[18px]" />
        </button>
        <button
          type="button"
          onClick={() => uploadRef.current?.click()}
          disabled={uploadFiles.isPending}
          className="flex h-11 shrink-0 items-center gap-2 rounded-full bg-accent-fill px-5 text-[15px] font-bold text-white transition-[filter] hover:brightness-110 disabled:opacity-60"
        >
          {uploadFiles.isPending ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
          <span className="hidden @3xl/files:inline">Upload</span>
        </button>
        <input ref={uploadRef} type="file" multiple className="hidden" onChange={(event) => handleUpload(event.target.files)} />
        </>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-[22px] pt-4 pb-6">
        {showNewFolder ? (
          <form
            className="flex shrink-0 items-center gap-3 rounded-[18px] bg-surface py-2 pr-2 pl-3 shadow-[var(--shadow-hairline)]"
            onSubmit={(event) => {
              event.preventDefault();
              handleCreateFolder();
            }}
          >
            <HomeioIcon name="folder-data" size={30} />
            <input
              autoFocus
              aria-label="New folder name"
              value={newFolderName}
              onChange={(event) => setNewFolderName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setShowNewFolder(false);
                  setNewFolderName("");
                }
              }}
              placeholder="Folder name"
              className="h-9 min-w-0 flex-1 bg-transparent text-[15px] font-semibold outline-none placeholder:text-fg-3"
            />
            <button
              type="submit"
              disabled={!newFolderName.trim() || createFolder.isPending}
              className="h-9 rounded-full bg-accent-fill px-4 text-sm font-extrabold text-white disabled:opacity-50"
            >
              {createFolder.isPending ? <Loader2 className="size-4 animate-spin" /> : "Create"}
            </button>
          </form>
        ) : null}

        {browseQuery.isLoading ? (
          <Loader2 className="mt-16 size-6 animate-spin self-center text-fg-3" />
        ) : browseQuery.isError ? (
          <div className="mt-12 flex flex-col items-center gap-3 text-center">
            <p className="text-[15px] font-bold text-danger-ink">
              {browseQuery.error instanceof Error ? browseQuery.error.message : "Drive didn’t answer"}
            </p>
            <button
              type="button"
              onClick={() => void browseQuery.refetch()}
              className="h-10 rounded-full bg-surface-2 px-4 text-sm font-bold hover:bg-surface-3"
            >
              Try again
            </button>
          </div>
        ) : entries.length === 0 && folderId !== "root" ? (
          <p className="mt-16 self-center text-sm font-semibold text-fg-2">
            {folderId === "shared" ? "Nothing shared with you yet" : folderId === "recent" ? "Nothing changed in the last 30 days" : "This folder is empty"}
          </p>
        ) : (
          <>
            {folders.length > 0 || folderId === "root" ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-3">
                {folderId === "root"
                  ? (
                      [
                        { id: "shared", name: "Shared with me", detail: "From other people", icon: "shared-folder" },
                        { id: "recent", name: "Recent", detail: "Last 30 days", icon: "clock" },
                      ] as const
                    ).map((view) => (
                      <button
                        key={view.id}
                        type="button"
                        onClick={() => setNavStack((prev) => [...prev, { id: view.id, name: view.name }])}
                        className="flex w-full flex-col items-start gap-3 rounded-[20px] bg-surface p-4 text-left shadow-[var(--shadow-hairline)] transition-colors hover:bg-surface-2"
                      >
                        <HomeioIcon name={view.icon} size={56} lift />
                        <span className="flex w-full min-w-0 flex-col gap-0.5">
                          <span className="truncate text-[15px] font-bold">{view.name}</span>
                          <span className="truncate text-[13px] font-medium text-fg-2">{view.detail}</span>
                        </span>
                      </button>
                    ))
                  : null}
                {folders.map((folder) => (
                  <div key={folder.id} className="group relative">
                    <button
                      type="button"
                      onClick={() => navigateInto(folder)}
                      className="flex w-full flex-col items-start gap-3 rounded-[20px] bg-surface p-4 text-left shadow-[var(--shadow-hairline)] transition-colors hover:bg-surface-2"
                    >
                      <HomeioIcon name="folder-data" size={56} lift />
                      <span className="flex w-full min-w-0 flex-col gap-0.5 pr-6">
                        <span className="truncate text-[15px] font-bold">{folder.name}</span>
                        <span className="truncate text-[13px] font-medium text-fg-2">{formatDate(folder.modifiedAt) || "Folder"}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => copyToServer(folder)}
                      aria-label={`Copy ${folder.name} to this server`}
                      title="Copy to this server"
                      className="absolute right-10 bottom-3 flex size-8 items-center justify-center rounded-full text-fg-2 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-hover hover:text-fg focus-visible:opacity-100"
                    >
                      <HardDriveDownload className="size-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteConfirm(folder)}
                      aria-label={`Delete ${folder.name}`}
                      className="absolute right-2 bottom-3 flex size-8 items-center justify-center rounded-full text-fg-2 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-danger-soft hover:text-danger-ink focus-visible:opacity-100"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
            {files.length > 0 ? (
              <div className="flex flex-col overflow-hidden rounded-[20px] bg-surface shadow-[var(--shadow-hairline)]">
                {files.map((file) => {
                  const native = isGoogleNative(file.mimeType);
                  return (
                    <div key={file.id} className="group flex h-[54px] items-center gap-3 border-b border-line px-4 text-sm font-semibold last:border-b-0">
                      <File className="size-5 shrink-0 text-fg-2" />
                      <span className="min-w-0 flex-1 truncate font-extrabold">{file.name}</span>
                      <span className="hidden w-28 shrink-0 text-fg-2 @xl/files:block">
                        {native ? "Google document" : formatSize(file.size)}
                      </span>
                      <span className="hidden w-24 shrink-0 text-fg-2 @2xl/files:block">{formatDate(file.modifiedAt)}</span>
                      {native && file.webViewLink ? (
                        <a
                          href={file.webViewLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-surface-2 px-3.5 text-[13px] font-bold hover:bg-surface-3"
                        >
                          <ExternalLink className="size-3.5" />
                          Open in Drive
                        </a>
                      ) : (
                        <a
                          href={buildDriveDownloadUrl(connectionId, file.id, file.name, file.mimeType)}
                          download={file.name}
                          className="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-surface-2 px-3.5 text-[13px] font-bold hover:bg-surface-3"
                        >
                          <Download className="size-3.5" />
                          Download
                        </a>
                      )}
                      {native ? null : (
                        <button
                          type="button"
                          onClick={() => copyToServer(file)}
                          className="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-surface-2 px-3.5 text-[13px] font-bold hover:bg-surface-3"
                        >
                          <HardDriveDownload className="size-3.5" />
                          Copy to this server
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setDeleteConfirm(file)}
                        aria-label={`Delete ${file.name}`}
                        className="flex size-8 shrink-0 items-center justify-center rounded-full text-fg-2 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-danger-soft hover:text-danger-ink focus-visible:opacity-100"
                      >
                        <Trash2 className="size-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </>
        )}
      </div>

      {deleteConfirm ? (
        <div className="homeio-anim-overlay absolute inset-0 z-20 flex items-center justify-center bg-scrim px-4 backdrop-blur-[4px]" data-state="open">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label={`Delete ${deleteConfirm.name}?`}
            data-state="open"
            className="homeio-anim-dialog flex w-full max-w-[420px] flex-col gap-3 rounded-[28px] bg-surface p-6 shadow-[var(--shadow-panel)]"
          >
            <h3 className="text-[22px] leading-tight font-extrabold">Delete “{deleteConfirm.name}”?</h3>
            <p className="text-[15px] font-medium text-fg-2">It goes to the Trash of your Google Drive.</p>
            <div className="mt-1 flex justify-end gap-2.5">
              <button
                type="button"
                autoFocus
                onClick={() => setDeleteConfirm(null)}
                className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold hover:bg-surface-3"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleDelete(deleteConfirm)}
                disabled={deleteFile.isPending}
                className="flex h-11 items-center gap-2 rounded-full bg-danger-fill px-5 text-[15px] font-extrabold text-white hover:brightness-110 disabled:opacity-60"
              >
                {deleteFile.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
                Delete
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
