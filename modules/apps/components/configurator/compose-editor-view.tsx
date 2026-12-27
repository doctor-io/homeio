import { useState } from "react";

type ComposeEditorViewProps = {
  composeDraft: string;
  onChange: (next: string) => void;
  parseError: string | null;
  installedAppId?: string;
};

export function ComposeEditorView({ composeDraft, onChange, parseError, installedAppId }: ComposeEditorViewProps) {
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  async function downloadPrevious() {
    setDownloading(true);
    setHistoryError(null);
    try {
      const response = await fetch(`/api/v1/store/apps/${encodeURIComponent(installedAppId!)}/compose/previous`);
      if (!response.ok) throw new Error(response.status === 404 ? "No previous revision yet." : "Could not download the revision.");
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "previous-compose.yml";
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : "Could not download the revision.");
    } finally {
      setDownloading(false);
    }
  }
  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 py-3">
      <div className="mb-2 rounded-lg border border-glass-border bg-secondary/25 px-2.5 py-1.5 text-2xs text-muted-foreground">
        Docker Compose is the source of truth. Classic fields are derived from this draft.
      </div>

      {installedAppId ? (
        <div className="mb-2 text-xs text-muted-foreground">
          <button type="button" disabled={downloading} onClick={() => void downloadPrevious()}
            className="rounded-md border border-glass-border px-2 py-1 text-foreground disabled:opacity-50">
            {downloading ? "Downloading…" : "Download previous Compose"}
          </button>
          <p className="mt-1">YAML only; may contain secrets. Review before reusing. App data and .env are not restored.</p>
          {historyError ? <p role="status">{historyError}</p> : null}
        </div>
      ) : null}
      {parseError ? (
        <div className="mb-2 rounded-lg border border-status-red/40 bg-status-red/10 px-2.5 py-1.5 text-2xs text-status-red">
          Unable to parse compose: {parseError}
        </div>
      ) : null}

      <textarea
        aria-label="Docker Compose"
        value={composeDraft}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-0 flex-1 w-full resize-none rounded-lg border border-glass-border bg-secondary/20 p-2.5 font-mono text-xs leading-4 text-foreground outline-none focus:border-primary/50"
      />
    </section>
  );
}
