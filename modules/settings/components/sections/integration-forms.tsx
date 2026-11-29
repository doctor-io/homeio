"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Notice } from "@/modules/settings/components/settings-parts";
import { queryKeys } from "@/lib/shared/query-keys";
import type { GoogleOAuthConfigPublic } from "@/lib/shared/contracts/google-drive";
import { cn } from "@/lib/utils";
import { Check, Eye, EyeOff, ExternalLink } from "@/components/icons/platform-icons";

const SETTINGS_PANEL_INSET = "rounded-2xl bg-bg";

export async function fetchGoogleOAuthConfig(): Promise<GoogleOAuthConfigPublic> {
  const res = await fetch("/api/v1/settings/google-oauth", { cache: "no-store" });
  const json = (await res.json()) as { data?: GoogleOAuthConfigPublic; error?: string };
  if (!res.ok) throw new Error(json.error ?? "This couldn’t be read");
  return json.data!;
}

async function saveGoogleOAuthConfig(payload: { clientId: string; clientSecret: string; redirectUri: string }): Promise<GoogleOAuthConfigPublic> {
  const res = await fetch("/api/v1/settings/google-oauth", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { data?: GoogleOAuthConfigPublic; error?: string };
  if (!res.ok) throw new Error(json.error ?? "This couldn’t be saved");
  return json.data!;
}

async function clearGoogleOAuthConfig(): Promise<void> {
  const res = await fetch("/api/v1/settings/google-oauth", { method: "DELETE" });
  if (!res.ok) throw new Error("This couldn’t be removed");
}

function InputRow({ label, description, children }: { label: string; description?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 border-t border-line py-3 @lg/form:flex-row @lg/form:items-start @lg/form:justify-between @lg/form:gap-4">
      <div className="min-w-0 flex-1">
        <div className="text-[14.5px] font-bold text-fg">{label}</div>
        {description && <div className="mt-0.5 text-[12.5px] font-medium text-fg-2">{description}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

const inputCls = "h-10 w-full min-w-0 rounded-[12px] border border-line-strong bg-surface px-3 text-sm font-semibold text-fg outline-none placeholder:text-fg-3 focus:border-accent-fill focus:ring-[3px] focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 @lg/form:w-64";

export function GoogleDriveConfig() {
  const queryClient = useQueryClient();
  const { data: saved, isLoading } = useQuery({
    queryKey: queryKeys.googleOAuthConfig,
    queryFn: fetchGoogleOAuthConfig,
  });

  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [redirectUri, setRedirectUri] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [savedOk, setSavedOk] = useState(false);

  const originDefault = typeof window !== "undefined"
    ? `${window.location.origin}/api/v1/files/google-drive/callback`
    : "http://localhost:3000/api/v1/files/google-drive/callback";
  const effectiveRedirectUri = redirectUri || saved?.redirectUri || originDefault;

  const saveMutation = useMutation({
    mutationFn: saveGoogleOAuthConfig,
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.googleOAuthConfig });
      void queryClient.invalidateQueries({ queryKey: queryKeys.googleDriveConnections });
      setClientSecret("");
      setClientId("");
      setRedirectUri("");
      setSavedOk(true);
      setTimeout(() => setSavedOk(false), 3000);
      void data;
    },
  });

  const clearMutation = useMutation({
    mutationFn: clearGoogleOAuthConfig,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.googleOAuthConfig });
      void queryClient.invalidateQueries({ queryKey: queryKeys.googleDriveConnections });
    },
  });

  const isConfigured = Boolean(saved?.clientId && saved?.hasSecret);
  const isBusy = saveMutation.isPending || clearMutation.isPending || isLoading;

  function handleSave() {
    const id = clientId.trim() || saved?.clientId || "";
    const secret = clientSecret.trim();
    const uri = redirectUri.trim() || effectiveRedirectUri;
    if (!id || !secret || !uri) return;
    saveMutation.mutate({ clientId: id, clientSecret: secret, redirectUri: uri });
  }

  const hasChanges = clientId.trim().length > 0 || clientSecret.trim().length > 0 || (redirectUri.trim().length > 0 && redirectUri.trim() !== saved?.redirectUri);
  const canSave = hasChanges && (clientSecret.trim().length > 0);

  return (
    <div className="flex flex-col gap-1">
      {/* Status banner */}
      {isConfigured && !saveMutation.error && (
        <Notice tone="info">{savedOk ? "Saved." : `OAuth app configured · Client ID: ${saved?.clientId?.slice(0, 20)}...`}</Notice>
      )}
      {saveMutation.error && (
        <Notice tone="warn">{(saveMutation.error as Error).message}</Notice>
      )}
      {clearMutation.error && (
        <Notice tone="warn">{(clearMutation.error as Error).message}</Notice>
      )}

      {/* Setup guide link */}
      <div className={cn(SETTINGS_PANEL_INSET, "flex items-center justify-between px-4 py-2.5")}>
        <div className="text-[12.5px] text-fg-2">
          You need a Google Cloud project with the Drive API enabled and an OAuth 2.0 Client ID.
        </div>
        <a
          href="https://console.cloud.google.com/apis/credentials"
          target="_blank"
          rel="noopener noreferrer"
          className="ml-4 flex shrink-0 items-center gap-1 text-[12.5px] text-link hover:underline"
        >
          Google Cloud Console
          <ExternalLink className="size-3" />
        </a>
      </div>

      {/* Redirect URI (read-only hint) */}
      <div className={cn(SETTINGS_PANEL_INSET, "flex items-center justify-between gap-4 px-4 py-2.5")}>
        <div className="min-w-0 flex-1">
          <div className="text-sm text-fg">Redirect URI</div>
          <div className="mt-0.5 text-[12.5px] text-fg-2">Add this exact URI to your OAuth client&apos;s Authorized redirect URIs</div>
        </div>
        <code className="rounded bg-surface px-2 py-1 font-mono text-xs text-fg">
          {effectiveRedirectUri}
        </code>
      </div>

      <form onSubmit={(e) => { e.preventDefault(); handleSave(); }}>
        {/* Custom redirect URI override */}
        <InputRow
          label="Custom redirect URI"
          description="Override only if you need a different URL than the one shown above"
        >
          <input
            value={redirectUri}
            onChange={(e) => setRedirectUri(e.target.value)}
            placeholder={saved?.redirectUri ?? originDefault}
            disabled={isBusy}
            className={inputCls}
          />
        </InputRow>

        {/* Client ID */}
        <InputRow label="Client ID" description="From Google Cloud Console → OAuth 2.0 Client IDs">
          <input
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder={saved?.clientId ? `${saved.clientId.slice(0, 24)}…` : "1234567890-abc...apps.googleusercontent.com"}
            disabled={isBusy}
            className={inputCls}
          />
        </InputRow>

        {/* Client Secret */}
        <InputRow label="Client secret" description="Kept encrypted in the database">
          <div className="relative">
            <input
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              type={showSecret ? "text" : "password"}
              placeholder={saved?.hasSecret ? "••••••••••••••••" : "GOCSPX-..."}
              disabled={isBusy}
              className={cn(inputCls, "pr-9")}
            />
            <button
              type="button"
              onClick={() => setShowSecret((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-fg-3 hover:text-fg"
              tabIndex={-1}
            >
              {showSecret ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            </button>
          </div>
        </InputRow>

        {/* Actions */}
        <div className={cn(SETTINGS_PANEL_INSET, "flex items-center justify-between px-4 py-2.5")}>
          {isConfigured ? (
            <button
              type="button"
              onClick={() => clearMutation.mutate()}
              disabled={isBusy}
              className="text-[12.5px] text-danger-ink hover:underline disabled:opacity-50"
            >
              {clearMutation.isPending ? "Removing…" : "Remove credentials"}
            </button>
          ) : (
            <span />
          )}
          <button
            type="submit"
            disabled={!canSave || isBusy}
            className="flex h-9 items-center gap-1.5 rounded-full bg-accent-fill px-4 text-[13px] font-extrabold text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            {savedOk && <Check className="size-3" />}
            {saveMutation.isPending ? "Saving…" : savedOk ? "Saved" : "Save credentials"}
          </button>
        </div>
      </form>
    </div>
  );
}
