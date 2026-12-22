"use client";

import { getFileIcon, type FileEntry } from "@/modules/files/components/file-manager-presenters";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import { cn } from "@/lib/utils";
import { formatBytesCompact } from "@/lib/client/format";
import type { FileInfoResponse } from "@/lib/shared/contracts/files";
import { FileArchive, Trash2, Upload, X } from "@/components/icons/platform-icons";
import type { ReactNode } from "react";

// The small dialogs of Files, in the Kit's shape: 28px corners, a 22px title,
// 44px fields and pill buttons.

const fieldClass =
  "h-11 w-full rounded-[14px] border border-line bg-surface px-3.5 text-[15px] font-medium text-fg outline-none transition-colors placeholder:text-fg-3 focus:border-2 focus:border-accent-fill focus:px-[13px]";
const secondaryButton =
  "h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold transition-colors hover:bg-surface-3 disabled:opacity-50";
const primaryButton =
  "h-11 rounded-full bg-accent-fill px-5 text-[15px] font-extrabold text-white transition-[filter] hover:brightness-110 disabled:opacity-50";

function KitDialog({
  label,
  onClose,
  children,
  width = "max-w-[440px]",
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
  width?: string;
}) {
  return (
    <div
      className="homeio-anim-overlay absolute inset-0 z-[205] flex items-center justify-center bg-scrim px-4 backdrop-blur-[4px]"
      data-state="open"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        data-state="open"
        className={cn(
          "homeio-anim-dialog flex max-h-full w-full flex-col gap-3.5 overflow-y-auto rounded-[28px] bg-surface p-6 font-sans text-fg shadow-[var(--shadow-panel)]",
          width,
        )}
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

function NameDialog({
  label,
  title,
  icon,
  fieldLabel,
  value,
  placeholder,
  error,
  pending,
  submitLabel,
  submitDisabled,
  onChange,
  onClose,
  onSubmit,
}: {
  label: string;
  title: string;
  icon: ReactNode;
  fieldLabel: string;
  value: string;
  placeholder: string;
  error: string | null;
  pending: boolean;
  submitLabel: string;
  submitDisabled: boolean;
  onChange: (value: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  return (
    <KitDialog label={label} onClose={onClose}>
      <div className="flex items-center gap-3">
        {icon}
        <h3 className="min-w-0 truncate text-[22px] leading-tight font-extrabold tracking-[-0.01em]">{title}</h3>
      </div>
      <label className="flex flex-col gap-1.5 text-[13px] font-bold">
        {fieldLabel}
        <input
          autoFocus
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              if (!submitDisabled) onSubmit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onClose();
            }
          }}
          aria-invalid={Boolean(error)}
          className={cn(fieldClass, error && "border-danger-fill")}
          placeholder={placeholder}
        />
      </label>
      {error ? <p className="text-[13px] font-semibold text-danger-ink">{error}</p> : null}
      <div className="mt-1 flex justify-end gap-2.5">
        <button type="button" onClick={onClose} disabled={pending} className={secondaryButton}>
          Cancel
        </button>
        <button type="button" onClick={onSubmit} disabled={submitDisabled} className={primaryButton}>
          {submitLabel}
        </button>
      </div>
    </KitDialog>
  );
}

export function CreateEntryDialog({
  dialog,
  isCreatePending,
  onClose,
  onDialogChange,
  onSubmit,
}: {
  dialog: { kind: "file" | "folder"; name: string; error: string | null };
  isCreatePending: boolean;
  onClose: () => void;
  onDialogChange: (value: string) => void;
  onSubmit: () => void;
}) {
  const isFolder = dialog.kind === "folder";
  return (
    <NameDialog
      label={isFolder ? "Create new folder" : "Create new file"}
      title={isFolder ? "New folder" : "New file"}
      icon={
        isFolder ? (
          <HomeioIcon name="folder-data" size={40} />
        ) : (
          <span className="flex size-10 items-center justify-center">
            {getFileIcon({ name: dialog.name || "file.txt", path: "", type: "file", ext: dialog.name.split(".").pop(), modified: "", modifiedAt: "", mtimeMs: 0 })}
          </span>
        )
      }
      fieldLabel={isFolder ? "Folder name" : "File name"}
      value={dialog.name}
      placeholder={isFolder ? "Holiday photos" : "notes.txt"}
      error={dialog.error}
      pending={isCreatePending}
      submitLabel={isCreatePending ? "Creating…" : "Create"}
      submitDisabled={dialog.name.trim().length === 0 || Boolean(dialog.error) || isCreatePending}
      onChange={onDialogChange}
      onClose={onClose}
      onSubmit={onSubmit}
    />
  );
}

export function RenameEntryDialog({
  dialog,
  isRenamePending,
  onClose,
  onDialogChange,
  onSubmit,
}: {
  dialog: { entry: FileEntry; name: string; error: string | null };
  isRenamePending: boolean;
  onClose: () => void;
  onDialogChange: (value: string) => void;
  onSubmit: () => void;
}) {
  return (
    <NameDialog
      label="Rename item"
      title={`Rename “${dialog.entry.name}”`}
      icon={
        dialog.entry.type === "folder" ? (
          <HomeioIcon name="folder-data" size={40} />
        ) : (
          <span className="flex size-10 items-center justify-center">{getFileIcon(dialog.entry)}</span>
        )
      }
      fieldLabel="New name"
      value={dialog.name}
      placeholder={dialog.entry.name}
      error={dialog.error}
      pending={isRenamePending}
      submitLabel={isRenamePending ? "Renaming…" : "Rename"}
      submitDisabled={
        dialog.name.trim().length === 0 ||
        dialog.name.trim() === dialog.entry.name ||
        Boolean(dialog.error) ||
        isRenamePending
      }
      onChange={onDialogChange}
      onClose={onClose}
      onSubmit={onSubmit}
    />
  );
}

/**
 * "Delete for good" and "Empty Trash" (the destructive confirmation of the
 * Kit): nothing comes back from either, so both ask first and say what goes.
 */
export function DeleteForeverDialog({
  title,
  message,
  confirmLabel,
  onCancel,
  onConfirm,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      className="homeio-anim-overlay absolute inset-0 z-[205] flex items-center justify-center bg-[rgba(17,19,24,0.32)] px-4 backdrop-blur-[2px]"
      data-state="open"
      onClick={onCancel}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        data-state="open"
        className="homeio-anim-dialog flex w-full max-w-[440px] flex-col gap-3.5 rounded-[28px] bg-surface p-[26px] font-sans text-fg shadow-[var(--shadow-panel)]"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
        }}
      >
        <span className="flex size-[52px] items-center justify-center rounded-full bg-danger-soft text-danger-ink">
          <Trash2 className="size-6" />
        </span>
        <h3 className="text-[22px] leading-tight font-extrabold tracking-[-0.01em]">{title}</h3>
        <p className="text-[15px] font-medium text-fg-2">{message}</p>
        <div className="mt-1 flex justify-end gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold transition-colors hover:bg-surface-3"
          >
            Cancel
          </button>
          <button
            type="button"
            autoFocus
            onClick={onConfirm}
            className="h-11 rounded-full bg-danger-fill px-[22px] text-[15px] font-extrabold text-white transition hover:brightness-95"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function getUploadPercent(progress: { loaded: number; total: number } | null) {
  if (!progress || progress.total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((progress.loaded / progress.total) * 100)));
}

/**
 * The uploads panel from the canvas ("Drop to upload"): a card in the corner
 * that leaves the folder usable while files go up. Unzipping uses it too.
 */
export function UploadProgressDialog({
  operation = "upload",
  progress,
  onCancel,
}: {
  operation?: "upload" | "unzip";
  progress: { loaded: number; total: number; waiting?: boolean } | null;
  onCancel?: () => void;
}) {
  const isUpload = operation === "upload";
  const progressPercent = getUploadPercent(progress);
  const done = progress !== null && progress.total > 0 && progress.loaded >= progress.total;
  const progressText = progress
    ? `${formatBytesCompact(progress.loaded)} of ${formatBytesCompact(progress.total)}`
    : isUpload
      ? "Getting ready"
      : "Extracting the archive";
  const title = isUpload ? (progress?.waiting ? "Waiting for the connection" : done ? "Finishing upload" : "Uploading files") : "Unzipping";
  const progressLabel = isUpload ? "Upload progress" : "Unzip progress";

  return (
    <section
      aria-label={progressLabel}
      className="animate-homeio-in absolute right-5 bottom-5 z-[204] flex w-[min(380px,calc(100%-2.5rem))] flex-col gap-2.5 rounded-[22px] bg-surface px-4 pt-3.5 pb-3 font-sans text-fg shadow-[var(--shadow-float)]"
    >
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-[12px] bg-accent-soft text-accent-ink">
          {isUpload ? <Upload className="size-[18px]" /> : <FileArchive className="size-[18px]" />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[15px] font-extrabold">{title}</span>
          <span className="truncate text-[13px] font-semibold text-fg-2 tabular-nums">{progressText}</span>
        </span>
        <span className="text-[13px] font-bold text-fg-2 tabular-nums">
          {progress ? `${progressPercent}%` : ""}
        </span>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-surface-3"
        role="progressbar"
        aria-label={progressLabel}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress ? progressPercent : undefined}
      >
        <div
          className={cn(
            "h-1.5 rounded-full transition-[width] duration-150",
            done ? "bg-ok" : "animate-homeio-sheen bg-accent-fill",
            !progress && "w-1/3",
          )}
          style={progress ? { width: `${progressPercent}%` } : undefined}
        />
      </div>
      {onCancel ? (
        <button
          type="button"
          onClick={onCancel}
          aria-label={`Cancel ${operation}`}
          className="self-end rounded-full px-3 py-1 text-[13px] font-bold text-fg-2 transition-colors hover:bg-hover hover:text-fg"
        >
          Cancel
        </button>
      ) : null}
    </section>
  );
}

export function FileInfoDialogOverlay({
  fileInfo,
  onClose,
}: {
  fileInfo: FileInfoResponse;
  onClose: () => void;
}) {
  const when = (iso: string) =>
    new Date(iso).toLocaleString(undefined, {
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  const rows = [
    {
      label: "Kind",
      value: fileInfo.type === "folder" ? "Folder" : fileInfo.ext ? `${fileInfo.ext.toUpperCase()} file` : "File",
    },
    { label: "Size", value: fileInfo.type === "folder" ? "—" : formatBytesCompact(fileInfo.sizeBytes) },
    { label: "Modified", value: when(fileInfo.modifiedAt) },
    { label: "Created", value: when(fileInfo.createdAt) },
    { label: "Where", value: fileInfo.path, mono: true },
    { label: "Permissions", value: fileInfo.permissions, mono: true },
  ];

  return (
    <KitDialog label="File info" onClose={onClose} width="max-w-[460px]">
      <div className="flex items-center gap-3">
        {fileInfo.type === "folder" ? (
          <HomeioIcon name="folder-data" size={46} />
        ) : (
          <span className="flex size-[46px] items-center justify-center">
            {getFileIcon({ ...fileInfo, modified: "", modifiedAt: "", mtimeMs: 0 } as FileEntry)}
          </span>
        )}
        <h3 className="min-w-0 flex-1 truncate text-[22px] leading-tight font-extrabold tracking-[-0.01em]">
          {fileInfo.name}
        </h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-surface-2 text-fg transition-colors hover:bg-surface-3"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <dl className="flex flex-col gap-3 rounded-[18px] bg-bg p-4">
        {rows.map(({ label, value, mono }) => (
          <div key={label} className="flex flex-col gap-px">
            <dt className="text-xs font-bold text-fg-2">{label}</dt>
            <dd className={cn("text-[15px] font-bold break-all", mono && "font-mono text-[13px] font-medium")}>{value}</dd>
          </div>
        ))}
      </dl>
    </KitDialog>
  );
}
