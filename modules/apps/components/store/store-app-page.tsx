"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Check, Loader2, X } from "@/components/icons/platform-icons";
import type { StoreAppDetail, StoreAppSummary } from "@/lib/shared/contracts/apps";
import { getStoreOperationActionLabel } from "@/lib/shared/store-operations";
import { cn } from "@/lib/utils";
import { CustomAppSourceActions } from "@/modules/apps/components/custom-app-source-actions";
import { StoreLogo } from "@/modules/apps/components/store/store-app-card";
import {
  failedSteps,
  imageTag,
  installSteps,
  isOperationBusy,
  nextFreePort,
  portConflict,
  webAddressLabel,
} from "@/modules/apps/components/store/store-model";
import type { AppOperationState } from "@/modules/apps/hooks/useStoreActions";

const PILL = "flex h-11 shrink-0 items-center justify-center gap-2 rounded-full px-5 text-[15px] font-bold whitespace-nowrap transition-colors disabled:opacity-60";
const PRIMARY = cn(PILL, "bg-accent-fill px-6 font-extrabold text-white hover:brightness-110");
const SECONDARY = cn(PILL, "bg-surface-2 text-fg hover:bg-surface-3");
const QUIET_DANGER = cn(PILL, "bg-transparent text-danger-ink hover:bg-danger-soft");
const BIG = "flex h-[52px] items-center justify-center rounded-full bg-accent-fill px-[34px] text-[17px] font-extrabold text-white shadow-[0_8px_22px_rgba(26,102,224,0.35)] transition hover:brightness-110 disabled:opacity-60";

const CARD = "flex flex-col gap-4 rounded-[22px] bg-surface px-[22px] py-5 shadow-[var(--shadow-hairline)]";

function sourceLine(app: StoreAppSummary) {
  const category = app.categories[0];
  const from = app.sourceKind === "custom" ? "added by you" : `from the ${app.sourceName} catalogue`;
  return [category, from].filter(Boolean).join(" · ");
}

/** What is running on this app right now, step by step, as on the "Installing" board. */
function OperationCard({
  app,
  operation,
  onBackground,
}: {
  app: StoreAppSummary;
  operation: AppOperationState;
  onBackground: () => void;
}) {
  const percent = Math.max(2, Math.min(100, operation.progressPercent));
  const stepped = operation.action === "install" || operation.action === "update" || operation.action === "redeploy";
  const title = `${getStoreOperationActionLabel(operation.action)}…`;

  return (
    <section aria-label={`${getStoreOperationActionLabel(operation.action)} ${app.name}`} className={CARD}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-extrabold">{title}</h2>
        <span className="text-sm font-bold text-fg-2 tabular-nums">{operation.progressPercent}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={`${title} ${app.name}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={operation.progressPercent}
        className="h-2.5 overflow-hidden rounded-[5px] bg-line"
      >
        <div
          className="animate-homeio-sheen h-full rounded-[5px] bg-accent-fill bg-[linear-gradient(90deg,rgba(255,255,255,0)_0%,rgba(255,255,255,0.4)_50%,rgba(255,255,255,0)_100%)] bg-[length:200%_100%] transition-[width] duration-500"
          style={{ width: `${percent}%` }}
        />
      </div>
      {stepped ? (
        <ol className="flex flex-col gap-0.5">
          {installSteps(operation, app.name).map((step) => (
            <li key={step.label} className="flex min-h-[42px] items-center gap-3">
              <span
                className={cn(
                  "flex size-[26px] shrink-0 items-center justify-center rounded-full text-white",
                  step.state === "done" ? "bg-[#16A34A]" : step.state === "now" ? "bg-accent-fill" : "bg-line",
                )}
              >
                {step.state === "done" ? <Check className="size-3.5" strokeWidth={3.2} /> : null}
                {step.state === "now" ? <Loader2 className="size-4 animate-spin" strokeWidth={3} /> : null}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className={cn("text-[15px]", step.state === "later" ? "font-semibold text-fg-2" : "font-extrabold")}>
                  {step.label}
                </span>
                <span className="text-[13px] font-semibold text-fg-2">{step.detail}</span>
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      <div className="flex flex-wrap gap-2.5">
        <button type="button" onClick={onBackground} className={SECONDARY}>
          Keep going in the background
        </button>
      </div>
    </section>
  );
}

/** "Install failed, fix offered": what broke, where it stopped, and the way out. */
function FailedCard({
  app,
  operation,
  ownerName,
  takenPorts,
  onRetry,
  onRetryOnPort,
  onConfigure,
}: {
  app: StoreAppSummary;
  operation: AppOperationState;
  ownerName: (appId: string) => string;
  takenPorts: number[];
  onRetry: () => void;
  onRetryOnPort: (port: number) => void;
  onConfigure: () => void;
}) {
  const conflict = portConflict(operation.message);
  const freePort = conflict ? nextFreePort(conflict.port, [conflict.port, ...takenPorts]) : null;
  const host = typeof window !== "undefined" ? window.location.hostname : "homeio.local";
  const why = conflict ? `Port ${conflict.port} is in use` : "Stopped here";
  return (
    <section role="alert" className={cn(CARD, "border border-danger-edge")}>
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-extrabold">{app.name} didn’t start</h2>
        <span className="text-[15px] font-medium text-fg-2">
          {conflict
            ? `Port ${conflict.port} is already used by ${conflict.owner ? ownerName(conflict.owner) : "another container"}, so ${app.name} could not open its web page.`
            : (operation.message ?? "The install stopped before it finished.")}
        </span>
      </div>
      <ol className="flex flex-col">
        {failedSteps(operation.failedStep, app.name, why).map((step) => (
          <li key={step.label} className="flex min-h-11 items-center gap-3">
            <span
              className={cn(
                "flex size-[26px] shrink-0 items-center justify-center rounded-full text-white",
                step.failed ? "bg-[#E5484D]" : "bg-[#16A34A]",
              )}
            >
              {step.failed ? <X className="size-3.5" strokeWidth={3.2} /> : <Check className="size-3.5" strokeWidth={3.2} />}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="text-[15px] font-extrabold">{step.label}</span>
              <span className="truncate text-[13px] font-semibold text-fg-2">{step.detail}</span>
            </span>
          </li>
        ))}
      </ol>
      {freePort ? (
        <div className="flex items-center gap-3 rounded-[18px] bg-accent-soft px-4 py-3.5">
          <HomeioIcon name="network" size={34} />
          <span className="flex min-w-0 flex-col">
            <span className="text-[15px] font-extrabold text-accent-ink">Use port {freePort} instead</span>
            <span className="text-[13px] font-semibold text-fg-2">
              Nothing else changes. {app.name} opens at {host}:{freePort}.
            </span>
          </span>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2.5">
        {freePort ? (
          <>
            <button type="button" onClick={() => onRetryOnPort(freePort)} className={PRIMARY}>
              Use {freePort} and retry
            </button>
            <button type="button" onClick={onConfigure} className={SECONDARY}>
              Choose another port
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={onRetry} className={PRIMARY}>
              Try again
            </button>
            <button type="button" onClick={onConfigure} className={SECONDARY}>
              Change settings first
            </button>
          </>
        )}
      </div>
    </section>
  );
}

export function StoreAppPage({
  app,
  detail,
  isLoading,
  operation,
  openUrl,
  actionError,
  removingCustom,
  onBack,
  onInstall,
  onConfigure,
  onUpdate,
  onStart,
  onUninstall,
  onRemoveCustom,
  onRetryOnPort,
  ownerName,
  takenPorts,
}: {
  app: StoreAppSummary | null;
  detail: StoreAppDetail | null | undefined;
  isLoading: boolean;
  operation?: AppOperationState;
  openUrl: string | null;
  actionError: string | null;
  removingCustom: boolean;
  onBack: () => void;
  onInstall: () => void;
  onConfigure: () => void;
  onUpdate: () => void;
  /** Set when the app is stopped: it has no page to open until it is started. */
  onStart?: () => void;
  onUninstall: () => void;
  onRemoveCustom: () => void;
  onRetryOnPort: (port: number) => void;
  ownerName: (appId: string) => string;
  takenPorts: number[];
}) {
  const shown = detail ?? app;
  if (!shown) {
    return (
      <div className="flex flex-1 items-center justify-center text-[15px] font-semibold text-fg-2">
        {isLoading ? <Loader2 className="size-6 animate-spin text-fg-3" /> : "This app is no longer in the store."}
      </div>
    );
  }

  const busy = isOperationBusy(operation);
  const failed = operation?.status === "error";
  const installFailed = failed && operation?.action === "install" && shown.status !== "installed";
  const installed = shown.status === "installed";
  const version = imageTag(shown.installedImage ?? shown.image);
  const newVersion = shown.updateAvailable ? imageTag(shown.image) : null;
  const screenshots = detail?.screenshots.length ? detail.screenshots : shown.heroImageUrl ? [shown.heroImageUrl] : [];
  const facts = [
    { k: "Version", v: version },
    { k: "Category", v: shown.categories[0] ?? null },
    { k: "Source", v: shown.sourceKind === "custom" ? "Added by you" : shown.sourceName },
    { k: installed ? "Web address" : "Opens on", v: installed ? webAddressLabel(openUrl) : shown.webUiPort ? `Port ${shown.webUiPort}` : null },
  ].filter((fact): fact is { k: string; v: string } => Boolean(fact.v));

  // The one big action beside the name, as on the app's page board.
  const mainAction = busy ? null : installed ? (
    onStart ? (
      <button type="button" onClick={onStart} className={BIG}>
        Start
      </button>
    ) : openUrl ? (
      <a href={openUrl} target="_blank" rel="noreferrer" className={BIG}>
        Open
      </a>
    ) : null
  ) : installFailed ? null : (
    <button type="button" onClick={onInstall} disabled={!detail} className={BIG}>
      {failed ? "Try again" : "Install"}
    </button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-[22px] overflow-y-auto px-7 py-[26px]">
      <div className="flex flex-wrap items-center gap-[22px]">
        <span className="rounded-[34px] shadow-[0_10px_26px_rgba(0,0,0,0.16)]">
          <StoreLogo app={shown} size={112} />
        </span>
        <div className="flex min-w-[min(100%,260px)] flex-1 flex-col gap-1.5">
          <h1 className="truncate text-[40px] leading-none font-extrabold tracking-[-0.025em]">{shown.name}</h1>
          {shown.tagline ? <span className="line-clamp-2 text-[17px] font-medium text-fg-2">{shown.tagline}</span> : null}
          <div className="mt-1 flex flex-wrap gap-1.5">
            {shown.categories.slice(0, 2).map((category) => (
              <span key={category} className="flex h-[26px] items-center rounded-full bg-window-control px-2.5 text-[12.5px] font-bold">
                {category}
              </span>
            ))}
            {installed ? (
              <span className="flex h-[26px] items-center rounded-full bg-ok-soft px-2.5 text-[12.5px] font-bold text-ok-ink">Installed</span>
            ) : null}
          </div>
        </div>
        {mainAction ? (
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            {mainAction}
            <span className="text-[13px] font-semibold text-fg-2">{sourceLine(shown)}</span>
          </div>
        ) : null}
      </div>

      {facts.length > 0 ? (
        <dl className="grid shrink-0 grid-cols-2 gap-y-3 border-y border-line py-3.5 @3xl/store:grid-cols-4">
          {facts.map((fact, at) => (
            <div key={fact.k} className={cn("flex min-w-0 flex-col gap-1 px-4", at > 0 && "@3xl/store:border-l @3xl/store:border-line")}>
              <dt className="text-[12.5px] font-bold text-fg-2">{fact.k}</dt>
              <dd className="truncate text-[15px] font-extrabold">{fact.v}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {operation && busy ? (
        <OperationCard app={shown} operation={operation} onBackground={onBack} />
      ) : installFailed && operation ? (
        <FailedCard
          app={shown}
          operation={operation}
          ownerName={ownerName}
          takenPorts={takenPorts}
          onRetry={onInstall}
          onRetryOnPort={onRetryOnPort}
          onConfigure={onConfigure}
        />
      ) : null}

      {screenshots.length > 0 ? (
        <div aria-label="Screenshots" className="-mx-7 flex shrink-0 snap-x snap-mandatory gap-3.5 overflow-x-auto scroll-px-7 px-7 [scrollbar-width:none]">
          {screenshots.map((src, at) => (
            <figure key={src} className="flex h-[262px] w-[min(640px,85%)] shrink-0 snap-start items-end justify-center overflow-hidden rounded-[26px] bg-accent-soft px-10 pt-7">
              {/* eslint-disable-next-line @next/next/no-img-element -- the catalogue's screenshot */}
              <img
                src={src}
                alt={`${shown.name} screenshot ${at + 1}`}
                className="h-full w-full rounded-t-[14px] bg-surface object-cover object-left-top shadow-[0_10px_30px_rgba(0,0,0,0.18)]"
              />
            </figure>
          ))}
        </div>
      ) : null}

      {busy || installFailed ? null : (
        <section aria-label={`About ${shown.name}`} className="flex flex-col gap-3">
          <h2 className="text-lg font-extrabold">About</h2>
          {failed ? (
            <p role="alert" className="rounded-[16px] bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
              {getStoreOperationActionLabel(operation!.action)} didn’t finish
              {operation!.message ? `: ${operation!.message}` : "."}
            </p>
          ) : null}
          {actionError ? (
            <p role="alert" className="rounded-[16px] bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
              {actionError}
            </p>
          ) : null}
          {/* The catalogue's note is the full description; the summary one is cut short. */}
          <p className="max-w-[760px] text-[15px] leading-[1.55] font-medium whitespace-pre-line text-fg-2">{detail?.note || shown.description}</p>
          <div className="flex flex-wrap gap-2.5">
            {installed ? (
              <>
                {shown.updateAvailable ? (
                  <button type="button" onClick={onUpdate} className={cn(PILL, "bg-accent-soft font-extrabold text-accent-ink hover:brightness-95")}>
                    {newVersion ? `Update to ${newVersion}` : "Update"}
                  </button>
                ) : null}
                <button type="button" onClick={onUninstall} className={QUIET_DANGER}>
                  Uninstall
                </button>
              </>
            ) : (
              <>
                <button type="button" onClick={onConfigure} disabled={!detail} className={SECONDARY}>
                  Change settings first
                </button>
                {shown.sourceKind === "custom" ? (
                  <button type="button" onClick={onRemoveCustom} disabled={removingCustom} className={QUIET_DANGER}>
                    {removingCustom ? "Removing…" : "Remove from the store"}
                  </button>
                ) : null}
              </>
            )}
          </div>
          {shown.sourceKind === "custom" ? <CustomAppSourceActions appId={shown.id} /> : null}
        </section>
      )}
    </div>
  );
}
