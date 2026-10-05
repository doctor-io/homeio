"use client";

import { Loader2 } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import { MonacoEditorPane } from "@/modules/files/components/content/file-manager-editor-pane";
import type { FileEntry } from "@/modules/files/components/file-manager-presenters";

// "Text editor" from the canvas: where the file is in small type, its name,
// whether it is saved, and the code on a white card.

export type TextEditorProps = {
  entry: FileEntry;
  folderLabel: string;
  /** Changes the editor's model when another file opens. */
  editorKey: string | null;
  language: string;
  content: string;
  hasUnsavedChanges: boolean;
  canSave: boolean;
  saving: boolean;
  notice: string | null;
  onChange: (value: string) => void;
  onSave: () => void;
};

export function TextEditor({
  entry,
  folderLabel,
  editorKey,
  language,
  content,
  hasUnsavedChanges,
  canSave,
  saving,
  notice,
  onChange,
  onSave,
}: TextEditorProps) {
  const status = saving ? "Saving…" : hasUnsavedChanges ? "Not saved" : "Saved";
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5 rounded-[22px] bg-bg p-[22px]">
      <div className="flex shrink-0 items-center gap-2.5">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13px] font-semibold text-fg-2">{folderLabel}</span>
          <h1 className="truncate text-[26px] leading-tight font-extrabold tracking-[-0.02em]">{entry.name}</h1>
        </div>
        <span
          role="status"
          className={cn(
            "flex shrink-0 items-center gap-1.5 text-[13px] font-bold",
            hasUnsavedChanges && !saving ? "text-warn-ink" : "text-ok-ink",
          )}
        >
          {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {status}
        </span>
        <button
          type="button"
          onClick={onSave}
          disabled={!canSave}
          title="Save (Ctrl/⌘ S)"
          className="h-10 shrink-0 rounded-full bg-accent-fill px-4 text-sm font-extrabold text-white transition-[filter,opacity] hover:brightness-110 disabled:bg-surface-2 disabled:text-fg-3"
        >
          Save
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden rounded-[20px] bg-surface shadow-[var(--shadow-hairline)]">
        <MonacoEditorPane
          key={editorKey ?? "editor"}
          language={language}
          value={content}
          onChange={onChange}
          onSave={onSave}
        />
      </div>
      {notice ? <p className="shrink-0 text-[13px] font-semibold text-fg-2">{notice}</p> : null}
    </div>
  );
}
