"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Loader2 } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import {
  classicStateToCompose,
  type ClassicConfigState,
} from "@/modules/apps/components/configurator/configurator-mapper";
import { ComposeRiskNotice } from "@/modules/apps/components/configurator/compose-risk-notice";
import { ComposeEditor } from "@/modules/apps/components/store/compose-editor";
import { ComposeForm, FIELD } from "@/modules/apps/components/store/compose-form";
import {
  appIdFor,
  foundRows,
  readCompose,
  readDockerRun,
  restartLabel,
  splitImage,
  STARTER_COMPOSE,
  STARTER_RUN,
  suggestName,
  type CustomAppMode,
} from "@/modules/apps/components/store/custom-app-model";
import { StorePageHeader } from "@/modules/apps/components/store/store-discover";
import { useSharedStoreActions } from "@/modules/apps/hooks/StoreActionsContext";
import {
  ComposeConflictsError,
  ComposeRisksError,
  type ComposeRiskDetail,
} from "@/modules/apps/hooks/useStoreActions";
import { useMemo, useState } from "react";

const MODES: { id: CustomAppMode; label: string; d: string }[] = [
  { id: "compose", label: "Docker Compose", d: "M8 4l-4 8 4 8M16 4l4 8-4 8" },
  { id: "run", label: "docker run", d: "M4 5h16v14H4zM8 10l3 2-3 2" },
  { id: "form", label: "Form", d: "M4 6h16M4 12h16M4 18h10" },
];

const CARD = "flex flex-col gap-2.5 rounded-[22px] bg-surface px-[18px] py-4 shadow-[var(--shadow-hairline)]";
const PRIMARY =
  "flex h-11 shrink-0 items-center justify-center gap-2 rounded-full bg-accent-fill px-5 text-[15px] font-extrabold whitespace-nowrap text-white transition-[filter] hover:brightness-110 disabled:opacity-50";
const SECONDARY =
  "flex h-11 shrink-0 items-center justify-center rounded-full bg-surface-2 px-[18px] text-sm font-bold whitespace-nowrap hover:bg-surface-3";

function ReadOnlyField({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-[5px] text-[12.5px] font-bold text-fg-2">
      {label}
      <span
        className={cn(
          "flex h-[42px] items-center truncate rounded-[12px] border border-line-strong bg-surface px-3 text-[13.5px] font-semibold text-fg",
          mono && "font-mono font-medium",
        )}
      >
        {value}
      </span>
    </div>
  );
}

/** "Add a custom app" from the canvas: Docker Compose, docker run, or a form. */
export function CustomAppPage({
  onOpenSidebar,
  onStarted,
}: {
  onOpenSidebar: () => void;
  /** The install started; the store shows its steps on the app page. */
  onStarted: (appId: string) => void;
}) {
  const { installCustomApp } = useSharedStoreActions();
  const [mode, setMode] = useState<CustomAppMode>("compose");
  const [composeDraft, setComposeDraft] = useState(STARTER_COMPOSE);
  const [runCommand, setRunCommand] = useState(STARTER_RUN);
  // Edited in place while the Form tab is open, so its rows keep their ids.
  const [formState, setFormState] = useState<ClassicConfigState | null>(null);
  const [typedName, setTypedName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [risks, setRisks] = useState<ComposeRiskDetail[] | null>(null);

  const composeReading = useMemo(() => readCompose(composeDraft), [composeDraft]);
  const runReading = useMemo(() => readDockerRun(runCommand), [runCommand]);
  const host = typeof window !== "undefined" ? window.location.hostname : "homeio.local";

  const current = mode === "run" ? (runReading.ok ? runReading.reading : null) : composeReading.ok ? composeReading : null;
  const suggested = current
    ? suggestName(mode === "run" && runReading.ok ? runReading.containerName : current.serviceName, current.state.dockerImage)
    : "my-app";
  const name = (typedName ?? suggested).trim();
  const canInstall = Boolean(current) && name.length > 0 && !busy;

  function switchMode(next: CustomAppMode) {
    setError(null);
    setRisks(null);
    if (next === "form") {
      // The form starts from the compose file, or from the converted command.
      const source = mode === "run" && runReading.ok ? runReading.compose : composeDraft;
      if (source !== composeDraft) setComposeDraft(source);
      const reading = readCompose(source);
      setFormState(reading.ok ? reading.state : null);
    }
    setMode(next);
  }

  function showRunAsCompose() {
    if (!runReading.ok) return;
    setComposeDraft(runReading.compose);
    setMode("compose");
  }

  async function install(acknowledgeRisks = false) {
    if (!canInstall) return;
    setBusy(true);
    setError(null);
    try {
      const result = (await installCustomApp({
        name,
        sourceType: mode === "run" ? "docker-run" : "docker-compose",
        source: mode === "run" ? runCommand : composeDraft,
        acknowledgeRisks,
      })) as { appId?: string } | undefined;
      setRisks(null);
      onStarted(result?.appId ?? appIdFor(name));
    } catch (failure) {
      // A refusal to install unseen is a question for the user, not an error.
      if (failure instanceof ComposeRisksError) setRisks(failure.risks);
      else if (failure instanceof ComposeConflictsError)
        setError(failure.conflicts.map((conflict) => conflict.detail).join(" · "));
      else setError(failure instanceof Error ? failure.message : "The install didn’t start.");
    } finally {
      setBusy(false);
    }
  }

  const installLabel = busy ? "Starting…" : `Install ${name || "app"}`;
  const installButton = (
    <button type="button" onClick={() => void install()} disabled={!canInstall} className={PRIMARY}>
      {busy ? <Loader2 className="size-4 animate-spin" /> : null}
      {installLabel}
    </button>
  );
  const feedback = (
    <>
      {risks ? (
        <ComposeRiskNotice risks={risks} isBusy={busy} onConfirm={() => void install(true)} onCancel={() => setRisks(null)} />
      ) : null}
      {error ? (
        <p role="alert" className="rounded-[16px] bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
          {error}
        </p>
      ) : null}
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-[22px]">
      <StorePageHeader
        title="Add a custom app"
        subtitle="Any Docker image, even if it is not in a store"
        onOpenSidebar={onOpenSidebar}
      >
        <div role="tablist" aria-label="Start from" className="flex shrink-0 gap-0.5 rounded-[22px] bg-surface-2 p-1">
          {MODES.map((item) => {
            const selected = item.id === mode;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => switchMode(item.id)}
                className={cn(
                  "flex h-9 items-center gap-2 rounded-[18px] px-4 text-sm",
                  selected ? "bg-surface font-extrabold shadow-[var(--shadow-hairline)]" : "font-semibold text-fg hover:bg-hover",
                )}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d={item.d} />
                </svg>
                {item.label}
              </button>
            );
          })}
        </div>
      </StorePageHeader>

      {mode === "compose" ? (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 @3xl/store:grid-cols-[1.3fr_1fr]">
          <ComposeEditor value={composeDraft} reading={composeReading} onChange={setComposeDraft} />
          <section aria-label="What Homeio found" className={CARD}>
            <h2 className="text-base font-extrabold">What Homeio found</h2>
            <div className="flex items-center gap-3">
              <HomeioIcon name="apps" size={52} />
              <label className="flex min-w-0 flex-1 flex-col gap-1 text-[12.5px] font-bold">
                App name
                <input
                  className={cn(FIELD, "h-10 text-[15px] font-bold")}
                  value={typedName ?? suggested}
                  onChange={(event) => setTypedName(event.target.value)}
                />
              </label>
            </div>
            {composeReading.ok ? (
              <dl className="flex flex-col">
                {foundRows(composeReading.state, host).map((row) => (
                  <div key={row.k} className="flex min-h-[42px] items-center gap-3 border-t border-line py-1.5">
                    <dt className="w-[90px] shrink-0 text-[13px] font-bold text-fg-2">{row.k}</dt>
                    <dd className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{row.v}</dd>
                    {row.warn ? <span className="shrink-0 text-xs font-extrabold text-warn-ink">{row.warn}</span> : null}
                  </div>
                ))}
              </dl>
            ) : (
              <p className="border-t border-line pt-3 text-[13px] font-semibold text-fg-2">
                Fix the file and Homeio shows here what it will run.
              </p>
            )}
            <span className="flex-1" />
            {feedback}
            {installButton}
          </section>
        </div>
      ) : null}

      {mode === "run" ? (
        <>
          <section aria-label="docker run command" className="flex shrink-0 flex-col gap-2.5 rounded-[22px] bg-[#15161B] px-[18px] py-4">
            <span className="flex items-center justify-between gap-3 text-sm font-extrabold text-[#F2F3F5]">
              Paste a docker run command
              <span
                role="status"
                className={cn(
                  "inline-flex h-[26px] max-w-[60%] items-center truncate rounded-full px-2.5 text-xs font-extrabold",
                  runReading.ok ? "bg-[rgba(34,197,94,0.16)] text-[#5FD38D]" : "bg-[rgba(229,72,77,0.18)] text-[#FF8A8A]",
                )}
              >
                {runReading.ok ? "Converted" : runReading.error}
              </span>
            </span>
            <textarea
              aria-label="docker run command"
              value={runCommand}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              rows={3}
              onChange={(event) => setRunCommand(event.target.value)}
              className="min-h-[76px] resize-y bg-transparent font-mono text-[13px] leading-[1.7] text-[#D8DBE0] caret-[#8DB8FF] outline-none"
            />
          </section>
          {runReading.ok ? (
            <div className="grid grid-cols-1 items-start gap-3 @3xl/store:grid-cols-3">
              <section aria-label="App" className={CARD}>
                <h2 className="text-base font-extrabold">App</h2>
                <label className="flex min-w-0 flex-col gap-[5px] text-[12.5px] font-bold text-fg-2">
                  Name
                  <input
                    className={cn(FIELD, "h-[42px] rounded-[12px] text-[13.5px]")}
                    value={typedName ?? suggested}
                    onChange={(event) => setTypedName(event.target.value)}
                  />
                </label>
                <ReadOnlyField label="Image" value={splitImage(runReading.reading.state.dockerImage).name} mono />
                <ReadOnlyField label="Tag" value={splitImage(runReading.reading.state.dockerImage).tag} mono />
              </section>
              <section aria-label="Network" className={CARD}>
                <h2 className="text-base font-extrabold">Network</h2>
                <ReadOnlyField label="Web page port on Homeio" value={runReading.reading.state.ports[0]?.host || "None"} mono />
                <ReadOnlyField label="Port in the container" value={runReading.reading.state.ports[0]?.container || "None"} mono />
                <ReadOnlyField label="Restart" value={restartLabel(runReading.reading.state.restartPolicy)} />
              </section>
              <section aria-label="Variables and folders" className={CARD}>
                <h2 className="text-base font-extrabold">Variables and folders</h2>
                {runReading.reading.state.envVars.map((row) => (
                  <ReadOnlyField key={row.id} label={row.key} value={row.value || "No value"} mono />
                ))}
                <ReadOnlyField
                  label="Folders"
                  value={
                    runReading.reading.state.volumes.length > 0
                      ? runReading.reading.state.volumes.map((volume) => `${volume.host} → ${volume.container}`).join(", ")
                      : `None, ${name || "the app"} keeps no data`
                  }
                />
              </section>
            </div>
          ) : null}
          {feedback}
          <div className="flex shrink-0 flex-wrap items-center gap-3 rounded-[22px] bg-surface py-3 pr-3.5 pl-[18px] shadow-[var(--shadow-hairline)]">
            <span className="min-w-0 flex-1 text-sm font-semibold text-fg-2">
              Homeio turned your command into settings you can edit later. Nothing runs until you install.
            </span>
            <button type="button" onClick={showRunAsCompose} disabled={!runReading.ok} className={SECONDARY}>
              Show as compose
            </button>
            {installButton}
          </div>
        </>
      ) : null}

      {mode === "form" ? (
        <>
          {formState ? (
            <>
              <label className="flex max-w-[420px] flex-col gap-[5px] text-[13px] font-bold">
                App name
                <input className={FIELD} value={typedName ?? suggested} onChange={(event) => setTypedName(event.target.value)} />
              </label>
              <ComposeForm
                state={formState}
                onChange={(next) => {
                  setFormState(next);
                  setComposeDraft((draft) => classicStateToCompose(next, draft));
                }}
              />
            </>
          ) : (
            <p className="rounded-[16px] bg-warn-soft px-4 py-3 text-sm font-semibold text-warn-ink">
              The compose file can’t be read, so there is nothing to show as a form. Fix it under Docker Compose first.
            </p>
          )}
          {feedback}
          <div className="flex shrink-0 flex-wrap items-center gap-3 rounded-[22px] bg-surface py-3 pr-3.5 pl-[18px] shadow-[var(--shadow-hairline)]">
            <span className="min-w-0 flex-1 text-sm font-semibold text-fg-2">
              Homeio writes the compose file from this form. Nothing runs until you install.
            </span>
            <button type="button" onClick={() => switchMode("compose")} className={SECONDARY}>
              Show as compose
            </button>
            {installButton}
          </div>
        </>
      ) : null}
    </div>
  );
}
