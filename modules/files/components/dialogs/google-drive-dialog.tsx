"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Loader2 } from "@/components/icons/platform-icons";
import { useEffect, useRef } from "react";
import { useGoogleDriveConnections, useRemoveGoogleDriveConnection } from "@/modules/files/hooks/useGoogleDrive";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/shared/query-keys";
import type { HomeioIconName } from "@/components/icons/icon-assets";

// "Connect Google Drive" from the canvas: what connecting does, in three
// lines, then Google's own consent screen in a popup.

type GoogleDriveDialogProps = {
  isOpen: boolean;
  onClose: () => void;
};

const POINTS: { icon: HomeioIconName; title: string; detail: string }[] = [
  { icon: "files", title: "Browse and open your Drive files", detail: "Preview, upload, download and delete them from Homeio" },
  { icon: "cloud-on-demand", title: "Nothing is copied to the server", detail: "Files are fetched when you open them" },
  { icon: "secret-key", title: "Disconnect any time", detail: "From this window. The key is stored encrypted." },
];

const pill = "h-11 rounded-full px-5 text-[15px] font-bold whitespace-nowrap transition-colors disabled:opacity-50";

export function GoogleDriveDialog({ isOpen, onClose }: GoogleDriveDialogProps) {
  const connectionsQuery = useGoogleDriveConnections();
  const removeConnection = useRemoveGoogleDriveConnection();
  const queryClient = useQueryClient();
  const popupRef = useRef<Window | null>(null);

  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === "gd-oauth-complete") {
        void queryClient.invalidateQueries({ queryKey: queryKeys.googleDriveConnections });
        popupRef.current = null;
      }
    }
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [queryClient]);

  if (!isOpen) return null;

  function handleConnect() {
    const popup = window.open(
      "/api/v1/files/google-drive/auth",
      "google-drive-auth",
      "width=600,height=700,left=200,top=100",
    );
    if (popup) popupRef.current = popup;
  }

  const connections = connectionsQuery.data?.connections ?? [];
  const isConfigured = connectionsQuery.data?.configured ?? true;

  return (
    <div
      className="homeio-anim-overlay absolute inset-0 z-[205] flex items-center justify-center bg-scrim px-4 backdrop-blur-[4px]"
      data-state="open"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Connect Google Drive"
        data-state="open"
        className="homeio-anim-dialog flex max-h-full w-full max-w-[520px] flex-col gap-[18px] overflow-y-auto rounded-[28px] bg-surface p-7 font-sans text-fg shadow-[var(--shadow-panel)]"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="flex flex-col items-start gap-2.5">
          <HomeioIcon name="google-drive" size={72} />
          <h1 className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">Connect Google Drive</h1>
          <span className="text-[15px] font-semibold text-fg-2">
            Your Drive appears in Files next to the folders on this server.
          </span>
        </div>

        {connectionsQuery.isLoading ? (
          <Loader2 className="size-6 animate-spin self-center text-fg-3" />
        ) : !isConfigured ? (
          <div className="rounded-[18px] bg-warn-soft p-4 text-sm font-semibold text-warn-ink">
            Google Drive isn’t set up on this server yet: it needs <code className="font-mono">GOOGLE_CLIENT_ID</code> and{" "}
            <code className="font-mono">GOOGLE_CLIENT_SECRET</code> in its environment.
          </div>
        ) : (
          <div className="flex flex-col gap-3.5 rounded-[20px] bg-bg p-4">
            {POINTS.map((point) => (
              <div key={point.title} className="flex items-center gap-3">
                <HomeioIcon name={point.icon} size={36} />
                <span className="flex flex-col">
                  <span className="text-[15px] font-extrabold">{point.title}</span>
                  <span className="text-[13px] font-semibold text-fg-2">{point.detail}</span>
                </span>
              </div>
            ))}
          </div>
        )}

        {connections.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {connections.map((connection) => (
              <li key={connection.id} className="flex items-center gap-3 rounded-[18px] bg-bg px-4 py-3">
                <HomeioIcon name="google-drive" size={30} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[15px] font-extrabold">{connection.displayName ?? connection.email}</span>
                  <span className="truncate text-[13px] font-semibold text-fg-2">{connection.email}</span>
                </span>
                <button
                  type="button"
                  onClick={() => removeConnection.mutate(connection.id)}
                  disabled={removeConnection.isPending}
                  className="h-9 shrink-0 rounded-full px-3.5 text-sm font-bold text-danger-ink transition-colors hover:bg-danger-soft disabled:opacity-50"
                >
                  Disconnect
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {isConfigured ? (
          <span className="text-[13px] font-semibold text-fg-2">
            Google will ask you to let Homeio see, edit, create and delete your Drive files.
          </span>
        ) : null}
        {connectionsQuery.error && isConfigured ? (
          <p className="text-[13px] font-semibold text-danger-ink">
            {connectionsQuery.error instanceof Error ? connectionsQuery.error.message : "That didn’t work. Try again."}
          </p>
        ) : null}

        <div className="flex justify-end gap-2.5">
          <button type="button" onClick={onClose} className={`${pill} bg-surface-2 hover:bg-surface-3`}>
            {connections.length > 0 ? "Done" : "Cancel"}
          </button>
          {isConfigured ? (
            <button
              type="button"
              onClick={handleConnect}
              className={`${pill} flex items-center gap-2 bg-accent-fill font-extrabold text-white hover:brightness-110`}
            >
              <HomeioIcon name="google-drive" size={22} />
              {connections.length > 0 ? "Add another account" : "Continue to Google"}
            </button>
          ) : null}
        </div>
      </section>
    </div>
  );
}
