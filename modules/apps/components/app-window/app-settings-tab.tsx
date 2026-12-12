"use client";

import { AppTile } from "@/components/icons/homeio-icon";
import { Loader2 } from "@/components/icons/platform-icons";
import { isHttpUrl } from "@/lib/shared/contracts/desktop-links";
import { cn } from "@/lib/utils";
import {
  buildSettingsPayloadFromClassic,
  classicStateToCompose,
  safeComposeToClassicState,
  type ClassicConfigState,
} from "@/modules/apps/components/configurator/configurator-mapper";
import type { AppWindowData } from "@/modules/apps/components/app-window/app-window-model";
import { HealthPolicyCard } from "@/modules/apps/components/health-policy-card";
import { ComposeEditor } from "@/modules/apps/components/store/compose-editor";
import { ComposeForm, FIELD } from "@/modules/apps/components/store/compose-form";
import { readCompose } from "@/modules/apps/components/store/custom-app-model";
import { useSharedStoreActions } from "@/modules/apps/hooks/StoreActionsContext";
import { useAppCompose } from "@/modules/apps/hooks/useAppCompose";
import { useId, useMemo, useState } from "react";

// Store icons are served by Homeio itself, so a path on this server is as valid as a URL (the settings route accepts both).
const isIconAddress = (value: string) => value === "" || isHttpUrl(value) || /^\/(?!\/)/.test(value);

const isHost = (state: ClassicConfigState) => state.network.trim().toLowerCase() === "host";
const networkOf = (state: ClassicConfigState) => (isHost(state) ? "host" : state.network);

/**
 * The settings a person can tell apart, one string each. On the server's network
 * the ports give way to the one web page port; when the network itself changed,
 * both are left out so the switch counts once.
 */
function settingsOf(state: ClassicConfigState, networkChanged: boolean) {
  const ports = networkChanged
    ? []
    : isHost(state)
      ? [`web ${state.webUi.port.trim()}`]
      : state.ports.map((port) => `port ${port.host}:${port.container}/${port.protocol}`);
  return new Set([
    `image ${state.dockerImage}`,
    `restart ${state.restartPolicy}`,
    `memory ${state.memoryLimit}`,
    `network ${networkOf(state)}`,
    ...ports,
    ...state.volumes.map((volume) => `folder ${volume.host}:${volume.container}:${volume.mode ?? ""}`),
    ...state.envVars.map((row) => `env ${row.key}=${row.value}`),
  ]);
}

/**
 * How many settings differ, the way a person counts them: a changed tag is one
 * change, not every line the form rewrote around it.
 */
export function countChanges(before: ClassicConfigState, after: ClassicConfigState) {
  const networkChanged = networkOf(before) !== networkOf(after);
  const a = settingsOf(before, networkChanged);
  const b = settingsOf(after, networkChanged);
  const removed = [...a].filter((item) => !b.has(item)).length;
  const added = [...b].filter((item) => !a.has(item)).length;
  return Math.max(removed, added);
}

function IconField({ value, valid, onChange }: { value: string; valid: boolean; onChange: (next: string) => void }) {
  const id = useId();
  return (
    <div className="flex items-center gap-4 rounded-[22px] bg-surface px-[18px] py-4 shadow-[var(--shadow-hairline)]">
      <AppTile src={valid && value.trim() ? value.trim() : null} size={56} className="shrink-0 shadow-[0_4px_14px_rgba(0,0,0,0.14)]" />
      <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
        <label htmlFor={id} className="text-[13px] font-bold">
          Icon
        </label>
        <input
          id={id}
          aria-describedby={`${id}-hint`}
          aria-invalid={!valid}
          className={FIELD}
          value={value}
          placeholder="https://…/icon.png"
          onChange={(event) => onChange(event.target.value)}
        />
        <span id={`${id}-hint`} className="text-[13px] font-semibold text-fg-2">
          {valid ? "An image address. Leave it empty for the default icon." : "Use an address starting with http:// or https://."}
        </span>
      </div>
    </div>
  );
}

function SettingsEditor({
  data,
  initialCompose,
  initialState,
  primaryServiceName,
  onSaved,
}: {
  data: AppWindowData;
  onSaved?: () => void;
  initialCompose: string;
  initialState: ClassicConfigState;
  primaryServiceName?: string;
}) {
  const { saveAppSettings } = useSharedStoreActions();
  const [mode, setMode] = useState<"form" | "file">("form");
  const [draft, setDraft] = useState(initialCompose);
  const [formState, setFormState] = useState(initialState);
  const [iconUrl, setIconUrl] = useState(initialState.iconUrl);
  const icon = iconUrl.trim();
  const iconValid = isIconAddress(icon);
  // Only the tile changes: saved without touching the container.
  const iconChanged = icon !== initialState.iconUrl.trim();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Typed in the file: an edit the form can't see (a command, a label) still counts.
  const [fileEdited, setFileEdited] = useState(false);
  const reading = useMemo(() => readCompose(draft), [draft]);
  const parsedDraft = useMemo(
    () =>
      safeComposeToClassicState({
        composeDraft: draft,
        seed: { title: initialState.title, iconUrl: initialState.iconUrl, webUiLink: initialState.webUiLink },
        appId: data.appId,
        primaryServiceName,
      }).state,
    [data.appId, draft, initialState.iconUrl, initialState.title, initialState.webUiLink, primaryServiceName],
  );
  // On the server's network the compose has no ports, so the web page port lives
  // only in the form: carry it over to what is counted and saved.
  const withWebPort = (parsed: ClassicConfigState) =>
    mode === "form" && isHost(parsed) ? { ...parsed, webUi: formState.webUi } : parsed;
  const counted = parsedDraft ? countChanges(initialState, withWebPort(parsedDraft)) : 0;
  const movesToHost = Boolean(parsedDraft && isHost(parsedDraft)) && !isHost(initialState);
  const containerChanges = counted > 0 ? counted : fileEdited && draft.trim() !== initialCompose.trim() ? 1 : 0;
  const changes = containerChanges + (iconChanged ? 1 : 0);

  function switchMode(next: "form" | "file") {
    if (next === "form") {
      const parsed = safeComposeToClassicState({
        composeDraft: draft,
        seed: { title: initialState.title, iconUrl: initialState.iconUrl, webUiLink: initialState.webUiLink },
        appId: data.appId,
        primaryServiceName,
      });
      if (!parsed.state) {
        setError("The file can’t be read, so it can’t be shown as a form. Fix it first.");
        return;
      }
      setFormState(parsed.state);
    }
    setError(null);
    setMode(next);
  }

  function discard() {
    setFileEdited(false);
    setDraft(initialCompose);
    setFormState(initialState);
    setIconUrl(initialState.iconUrl);
    setError(null);
  }

  async function save() {
    const parsed = safeComposeToClassicState({
      composeDraft: draft,
      seed: { title: initialState.title, iconUrl: initialState.iconUrl, webUiLink: initialState.webUiLink },
      appId: data.appId,
      primaryServiceName,
    });
    if (!parsed.state) {
      setError(parsed.error ?? "The file can’t be read.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await saveAppSettings(
        buildSettingsPayloadFromClassic({
          appId: data.appId,
          current: { ...withWebPort(parsed.state), iconUrl: icon },
          initial: initialState,
          composeSource: draft,
          initialComposeSource: initialCompose,
        }),
      );
      onSaved?.();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The settings weren’t saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-[22px]">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-[min(100%,220px)] flex-1 flex-col gap-0.5">
          <span className="text-[13px] font-bold text-fg-2">{data.name}</span>
          <h1 className="text-[30px] leading-tight font-extrabold tracking-[-0.02em]">Settings</h1>
        </div>
        <div role="tablist" aria-label="Edit as" className="flex gap-0.5 rounded-[20px] bg-surface-2 p-1">
          {(
            [
              ["form", "Form"],
              ["file", "docker-compose.yml"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={mode === id}
              onClick={() => switchMode(id)}
              className={cn(
                "h-8 rounded-2xl px-4 text-[13.5px]",
                mode === id ? "bg-surface font-extrabold shadow-[var(--shadow-hairline)]" : "font-semibold hover:bg-hover",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <IconField value={iconUrl} valid={iconValid} onChange={setIconUrl} />

      {mode === "form" ? (
        <ComposeForm
          state={formState}
          onChange={(next) => {
            setFormState(next);
            setDraft((current) => classicStateToCompose(next, current, { appId: data.appId, primaryServiceName }));
          }}
        />
      ) : (
        <div className="flex min-h-[360px] flex-1 flex-col">
          <ComposeEditor
            value={draft}
            reading={reading}
            onChange={(next) => {
              setFileEdited(true);
              setDraft(next);
            }}
          />
        </div>
      )}

      <HealthPolicyCard appId={data.appId} />

      {error ? (
        <p role="alert" className="rounded-[16px] bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
          {error}
        </p>
      ) : null}

      <div className="sticky bottom-0 flex shrink-0 flex-wrap items-center gap-3 rounded-[22px] bg-surface py-3 pr-3.5 pl-[18px] shadow-[var(--shadow-float)]">
        <span className={cn("size-[9px] shrink-0 rounded-full", changes > 0 ? "bg-accent-fill" : "bg-fg-3")} />
        <span className="min-w-0 flex-1 text-sm font-bold">
          {changes === 0
            ? "No changes"
            : containerChanges === 0
              ? `${changes} ${changes === 1 ? "change" : "changes"}`
              : `${changes} ${changes === 1 ? "change" : "changes"} · ${movesToHost ? "the app moves to the server’s network; " : ""}saving recreates the container, so it is offline for a moment`}
        </span>
        <button
          type="button"
          onClick={discard}
          disabled={changes === 0 || saving}
          className="h-11 rounded-full bg-surface-2 px-[18px] text-sm font-bold hover:bg-surface-3 disabled:opacity-50"
        >
          Discard
        </button>
        <button
          type="button"
          onClick={() => void save()}
          disabled={changes === 0 || saving || data.busy || !reading.ok || !iconValid}
          className="flex h-11 items-center gap-2 rounded-full bg-accent-fill px-5 text-sm font-extrabold text-white hover:brightness-110 disabled:opacity-50"
        >
          {saving ? <Loader2 className="size-4 animate-spin" /> : null}
          {containerChanges === 0 ? "Save" : "Save and restart"}
        </button>
      </div>
    </div>
  );
}

export function AppSettingsTab({ data, onSaved }: { data: AppWindowData; onSaved?: () => void }) {
  const composeQuery = useAppCompose(data.appId, true, "installed");
  const compose = composeQuery.data?.compose;
  const primaryServiceName = composeQuery.data?.primaryServiceName;

  const initialState = useMemo(() => {
    if (!compose) return null;
    return safeComposeToClassicState({
      composeDraft: compose,
      seed: {
        title: data.name,
        iconUrl: data.logoUrl ?? "",
        fallbackPort: data.port,
        webUiLink: data.installed?.webUiUrl ?? null,
      },
      appId: data.appId,
      primaryServiceName,
    }).state;
  }, [compose, data.appId, data.installed?.webUiUrl, data.logoUrl, data.name, data.port, primaryServiceName]);

  if (composeQuery.isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Loader2 className="size-6 animate-spin text-fg-3" />
      </div>
    );
  }
  if (!compose || !initialState) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-[15px] font-semibold text-fg-2">
          {composeQuery.error instanceof Error && composeQuery.error.message.includes("installed_compose_missing")
            ? "This app’s compose file is missing, so its settings can’t be shown."
            : "The app’s compose file didn’t load."}
        </p>
        <button
          type="button"
          onClick={() => void composeQuery.refetch()}
          className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold hover:bg-surface-3"
        >
          Try again
        </button>
      </div>
    );
  }
  // Keyed by the file, so a save that changes it starts the editor afresh.
  return (
    <SettingsEditor
      key={compose}
      data={data}
      initialCompose={compose}
      initialState={initialState}
      primaryServiceName={primaryServiceName}
      onSaved={onSaved}
    />
  );
}
