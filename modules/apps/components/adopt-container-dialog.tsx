"use client";

import { AppTile } from "@/components/icons/homeio-icon";
import { AlertTriangle, Check, Container } from "@/components/icons/platform-icons";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/progress";
import type { StoreOperation } from "@/lib/shared/contracts/apps";
import type { UnmanagedContainerDetails } from "@/lib/shared/contracts/docker";
import { useAdoptContainer, useContainerDetails } from "@/modules/apps/hooks/useUnmanagedContainers";
import { useStoreOperation } from "@/modules/apps/hooks/useStoreOperation";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";

/** The operation's step ids (server AdoptStep), in order. */
const STEPS = ["read", "saved", "rebuild", "check"] as const;
const MONO = "font-mono text-[13.5px] font-medium";
const NEUTRAL_BUTTON = "h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold hover:bg-surface-3";
const ALERT = "rounded-2xl bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink";

export function ContainerDialogHeader({ iconUrl, title, children }: { iconUrl: string | null; title: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4">
      <AppTile src={iconUrl} size={64} className="shadow-[0_4px_14px_rgba(0,0,0,0.14)]" fallback={<Container className="size-8 text-fg-2" />} />
      <div className="flex min-w-0 flex-col gap-1">
        <DialogTitle className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">{title}</DialogTitle>
        <DialogDescription className="text-[15px] leading-snug font-medium text-fg-2">{children}</DialogDescription>
      </div>
    </div>
  );
}

function foundRows(details: UnmanagedContainerDetails) {
  const rows: [string, string[]][] = [];
  if (details.projectContainers.length > 1) rows.push(["Containers", details.projectContainers]);
  rows.push(["Image", [details.image]]);
  if (details.ports.length) rows.push(["Ports", details.ports]);
  if (details.mounts.length) {
    rows.push(["Data", details.mounts.map((m) => (m.kind === "volume" ? `volume ${m.source} → ${m.target}` : `${m.source} → ${m.target}`))]);
  }
  const settings = [details.restart ? `restart ${details.restart}` : null, details.envCount ? `${details.envCount} environment values` : null];
  if (settings.some(Boolean)) rows.push(["Settings", settings.filter((line): line is string => line !== null)]);
  rows.push(["Started by", [details.composeWorkingDir ? `docker compose · ${details.composeWorkingDir}` : "docker run"]]);
  return rows;
}

function FoundDetails({ details, displayName }: { details: UnmanagedContainerDetails; displayName: string }) {
  const several = details.projectContainers.length > 1;
  const hostPort = details.ports[0]?.split(" → ")[0];
  return (
    <>
      <div className="flex flex-col rounded-[18px] bg-surface-2 px-[18px] py-1.5">
        {foundRows(details).map(([label, lines], index) => (
          <div key={label} className={`flex gap-4 py-[11px] ${index ? "border-t border-line" : ""}`}>
            <span className="w-24 shrink-0 text-sm font-extrabold">{label}</span>
            <span className="flex min-w-0 flex-col gap-[3px]">
              {lines.map((line) => (
                <span key={line} className={`${MONO} break-all`}>
                  {line}
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>
      {details.composeWorkingDir ? (
        <div className="flex gap-3 rounded-2xl bg-warn-soft px-4 py-3.5 text-warn-ink">
          <AlertTriangle className="mt-px size-5 shrink-0" />
          <span className="text-sm leading-normal font-semibold text-fg">
            A compose file in <span className={MONO}>{details.composeWorkingDir}</span> started it. Afterwards, don’t run{" "}
            <span className={MONO}>docker compose up</span> there again, or two copies of {displayName}{" "}
            {hostPort ? `will fight over port ${hostPort}.` : "will run at once."}
          </span>
        </div>
      ) : null}
      <span className="text-sm font-semibold text-fg-2">
        {displayName} stops for about 20 seconds while {several ? "its containers are" : "its container is"} rebuilt.
      </span>
    </>
  );
}

function TakeoverSteps({ operation, displayName, several }: { operation: StoreOperation | null; displayName: string; several: boolean }) {
  // A failure reports step "failed": remember how far it got.
  const [reached, setReached] = useState(0);
  const stepIndex = STEPS.indexOf(operation?.currentStep as (typeof STEPS)[number]);
  if (stepIndex > reached) setReached(stepIndex);
  const failed = operation?.status === "error";
  const labels = {
    read: "Read how it runs",
    saved: "Saved it as a Homeio app",
    rebuild: several ? "Rebuilding the containers" : "Rebuilding the container",
    check: `Checking ${displayName} opens`,
  };

  return (
    <>
      <ol className="flex flex-col gap-1">
        {STEPS.map((step, index) => {
          const done = operation?.status === "success" || index < reached;
          const running = !done && !failed && index === reached;
          return (
            <li
              key={step}
              data-state={done ? "done" : running ? "running" : "waiting"}
              className={`flex h-12 items-center gap-3.5 rounded-[14px] px-3.5 ${running ? "bg-accent-soft" : ""}`}
            >
              {done ? (
                <span className="flex size-[26px] shrink-0 items-center justify-center rounded-full bg-ok-soft text-ok-ink">
                  <Check className="size-3.5" strokeWidth={3.2} />
                </span>
              ) : running ? (
                <Spinner size={22} className="m-0.5" label={labels[step]} />
              ) : (
                <span aria-hidden className="m-0.5 size-[22px] shrink-0 rounded-full border-2 border-line-strong" />
              )}
              <span className={`flex-1 text-[15px] ${done || running ? "font-extrabold" : "font-semibold text-fg-2"}`}>{labels[step]}</span>
            </li>
          );
        })}
      </ol>
      {failed ? (
        <p role="alert" className={ALERT}>
          {operation?.errorMessage ?? "The takeover didn’t finish."}
        </p>
      ) : (
        <p className="text-sm leading-normal font-semibold text-fg-2">
          {several
            ? "If the new containers don’t start, Homeio puts the old ones back as they were."
            : "If the new container doesn’t start, Homeio puts the old one back as it was."}
        </p>
      )}
    </>
  );
}

/**
 * "Let Homeio manage …" (boards Manage with Homeio / Taking over): what Homeio
 * found, then the takeover's four steps once it runs.
 */
export function AdoptContainerDialog({
  containerName,
  displayName,
  iconUrl,
  open,
  onOpenChange,
}: {
  containerName: string;
  displayName: string;
  iconUrl: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const details = useContainerDetails(open ? containerName : null);
  const adopt = useAdoptContainer();
  const operationId = adopt.data?.operationId ?? null;
  const { operation } = useStoreOperation(operationId);
  const count = details.data?.projectContainers.length ?? 1;

  useEffect(() => {
    if (operation?.status !== "success") return;
    toast.success(`${displayName} is now managed by Homeio`);
    onOpenChange(false);
  }, [operation?.status, displayName, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="gap-[18px] p-7 pb-6 font-sans sm:max-w-[620px]">
        {operationId ? (
          <>
            <ContainerDialogHeader iconUrl={iconUrl} title={`Taking over ${displayName}`}>
              About 20 seconds. You can close this, it keeps going.
            </ContainerDialogHeader>
            <TakeoverSteps operation={operation} displayName={displayName} several={count > 1} />
            <div className="flex items-center gap-2.5">
              <span className="flex-1" />
              <button type="button" onClick={() => onOpenChange(false)} className={NEUTRAL_BUTTON}>
                Close
              </button>
            </div>
          </>
        ) : (
          <>
            <ContainerDialogHeader iconUrl={iconUrl} title={`Let Homeio manage ${displayName}`}>
              {count > 1
                ? `Homeio rebuilds its ${count} containers from how they run now. Their data stays where it is.`
                : "Homeio rebuilds the container from how it runs now. Its data stays where it is."}
            </ContainerDialogHeader>
            {details.data ? (
              <FoundDetails details={details.data} displayName={displayName} />
            ) : details.error ? (
              <p role="alert" className={ALERT}>
                {details.error.message}
              </p>
            ) : (
              <Spinner size={22} label="Reading how it runs" />
            )}
            {adopt.error ? (
              <p role="alert" className={ALERT}>
                {adopt.error.message}
              </p>
            ) : null}
            <div className="flex items-center gap-2.5">
              <span className="flex-1" />
              <button type="button" onClick={() => onOpenChange(false)} className={NEUTRAL_BUTTON}>
                Cancel
              </button>
              <button
                type="button"
                disabled={!details.data || adopt.isPending}
                onClick={() => adopt.mutate({ containerName })}
                className="h-11 rounded-full bg-accent-fill px-[22px] text-[15px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
              >
                {adopt.isPending ? "Starting…" : "Manage with Homeio"}
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
