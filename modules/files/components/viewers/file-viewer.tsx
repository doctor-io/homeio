"use client";

import { ArrowLeft, Download, Loader2 } from "@/components/icons/platform-icons";
import type { FileReadResponse } from "@/lib/shared/contracts/files";
import { cn } from "@/lib/utils";
import {
  formatFileSize,
  getFileIcon,
  type FileEntry,
} from "@/modules/files/components/file-manager-presenters";
import { MusicPlayer } from "@/modules/files/components/viewers/music-player";
import { PdfViewer } from "@/modules/files/components/viewers/pdf-viewer";
import { PhotoViewer } from "@/modules/files/components/viewers/photo-viewer";
import { TextEditor, type TextEditorProps } from "@/modules/files/components/viewers/text-editor";
import { VideoPlayer } from "@/modules/files/components/viewers/video-player";
import { useState, type ReactNode } from "react";

// The viewers from the canvas ("Photo viewer", "Video player", "Music player",
// "PDF viewer", "Text editor"). A file opens over the whole Files window, the
// way an app would, and "Files" takes you back to the folder.

export const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp", "avif", "svg"]);
export const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v", "mkv", "ogv"]);
export const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "oga", "m4a", "flac", "aac", "opus"]);

export function siblingsOfKind(entries: FileEntry[], exts: Set<string>) {
  return entries.filter((entry) => entry.type === "file" && exts.has((entry.ext ?? "").toLowerCase()));
}

export type FileViewerProps = {
  entry: FileEntry;
  viewer: FileReadResponse | null;
  isLoading: boolean;
  isError: boolean;
  errorMessage: string;
  assetUrl: (path: string) => string;
  /** The folder's entries, in display order, for previous/next and playlists. */
  siblings: FileEntry[];
  /** "Documents › Scans": where the file is. */
  folderLabel: string;
  hasUnsavedChanges: boolean;
  editor: Omit<TextEditorProps, "entry" | "folderLabel" | "hasUnsavedChanges">;
  onClose: () => void;
  onOpen: (entry: FileEntry) => void;
  onDownload: (entry: FileEntry) => void;
  onTrash: (entry: FileEntry) => void;
  onToggleStar: (entry: FileEntry) => void;
};

export function ViewerButton({
  label,
  onClick,
  children,
  className,
  pressed,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  className?: string;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "flex size-11 shrink-0 items-center justify-center rounded-full bg-surface text-fg shadow-[var(--shadow-hairline)] transition-colors hover:bg-surface-2 [&_svg]:size-[18px]",
        className,
      )}
    >
      {children}
    </button>
  );
}

function CenteredState({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-[22px] bg-bg p-8 text-center">
      {children}
    </div>
  );
}

export function FileViewer(props: FileViewerProps) {
  const { entry, viewer, isLoading, isError, errorMessage, hasUnsavedChanges, onClose, onDownload } = props;
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // A response for another path is stale: the next file is still loading.
  const current = viewer && viewer.path === entry.path ? viewer : null;
  const loading = isLoading || (!isError && current === null);

  function requestClose() {
    if (hasUnsavedChanges) setConfirmDiscard(true);
    else onClose();
  }

  let body: ReactNode;
  if (loading) {
    body = (
      <CenteredState>
        <Loader2 className="size-6 animate-spin text-fg-3" />
        <span className="text-sm font-semibold text-fg-2">Loading…</span>
      </CenteredState>
    );
  } else if (isError || !current) {
    body = (
      <CenteredState>
        <span className="text-[15px] font-bold text-danger-ink">{errorMessage || "This file can’t be opened."}</span>
      </CenteredState>
    );
  } else if (current.mode === "image") {
    body = <PhotoViewer {...props} />;
  } else if (current.mode === "video") {
    body = <VideoPlayer key={entry.path} {...props} />;
  } else if (current.mode === "audio") {
    body = <MusicPlayer {...props} />;
  } else if (current.mode === "pdf") {
    body = <PdfViewer {...props} />;
  } else if (current.mode === "text") {
    body = (
      <TextEditor
        {...props.editor}
        entry={entry}
        folderLabel={props.folderLabel}
        hasUnsavedChanges={hasUnsavedChanges}
      />
    );
  } else {
    body = (
      <CenteredState>
        <span className="flex size-14 items-center justify-center">{getFileIcon(entry)}</span>
        <span className="text-[17px] font-extrabold">
          {current.mode === "too_large" ? "Too large to open here" : "No viewer for this kind of file"}
        </span>
        <span className="max-w-sm text-sm font-semibold text-fg-2">
          {current.mode === "too_large"
            ? `${formatFileSize(current.sizeBytes)}. Files up to 2 MB open in the editor; download it to open it on your computer.`
            : "Download it to open it with an app on your computer."}
        </span>
        <button
          type="button"
          onClick={() => onDownload(entry)}
          className="mt-1 flex h-11 items-center gap-2 rounded-full bg-accent-fill px-5 text-[15px] font-extrabold text-white transition-[filter] hover:brightness-110"
        >
          <Download className="size-4" />
          Download
        </button>
      </CenteredState>
    );
  }

  return (
    <section
      role="dialog"
      aria-modal="true"
      aria-label={entry.name}
      data-state="open"
      className="homeio-anim-pop absolute inset-0 z-[150] flex flex-col gap-3 bg-[var(--window-glass)] px-3.5 pb-3.5 font-sans text-fg backdrop-blur-[36px] backdrop-saturate-[1.8]"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !confirmDiscard) {
          event.stopPropagation();
          requestClose();
        }
      }}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          onClick={requestClose}
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-surface pr-3.5 pl-2.5 text-sm font-bold text-fg shadow-[var(--shadow-hairline)] transition-colors hover:bg-surface-2"
        >
          <ArrowLeft className="size-4" />
          Files
        </button>
        <span className="min-w-0 truncate text-sm font-semibold text-fg-2">{props.folderLabel}</span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">{body}</div>

      {confirmDiscard ? (
        <div className="homeio-anim-overlay absolute inset-0 z-10 flex items-center justify-center bg-scrim px-4 backdrop-blur-[4px]" data-state="open">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label="Discard changes?"
            data-state="open"
            className="homeio-anim-dialog flex w-full max-w-[420px] flex-col gap-3 rounded-[28px] bg-surface p-6 shadow-[var(--shadow-panel)]"
          >
            <h3 className="text-[22px] leading-tight font-extrabold">Discard your changes?</h3>
            <p className="text-[15px] font-medium text-fg-2">
              The edits to “{entry.name}” are not saved. Closing loses them.
            </p>
            <div className="mt-1 flex justify-end gap-2.5">
              <button
                type="button"
                autoFocus
                onClick={() => setConfirmDiscard(false)}
                className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold transition-colors hover:bg-surface-3"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDiscard(false);
                  onClose();
                }}
                className="h-11 rounded-full bg-danger-fill px-5 text-[15px] font-extrabold text-white transition-[filter] hover:brightness-110"
              >
                Discard
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
