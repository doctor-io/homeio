"use client";

import { Check, Loader2 } from "@/components/icons/platform-icons";
import type { StoreAppDetail, StoreAppSummary } from "@/lib/shared/contracts/apps";
import { getStoreOperationActionLabel } from "@/lib/shared/store-operations";
import { cn } from "@/lib/utils";
import { CustomAppSourceActions } from "@/modules/apps/components/custom-app-source-actions";
import { StoreLogo } from "@/modules/apps/components/store/store-app-card";
import {
  imageTag,
  installSteps,
  isOperationBusy,
  webAddressLabel,
} from "@/modules/apps/components/store/store-model";
import type { AppOperationState } from "@/modules/apps/hooks/useStoreActions";

const PILL = "flex h-11 shrink-0 items-center justify-center gap-2 rounded-full px-5 text-[15px] font-bold whitespace-nowrap transition-colors disabled:opacity-60";
const PRIMARY = cn(PILL, "bg-accent-fill px-6 font-extrabold text-white hover:brightness-110");
const SECONDARY = cn(PILL, "bg-surface-2 text-fg hover:bg-surface-3");
const QUIET_DANGER = cn(PILL, "bg-transparent text-danger-ink hover:bg-danger-soft");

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
  onUninstall,
  onRemoveCustom,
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
  onUninstall: () => void;
  onRemoveCustom: () => void;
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
  const installed = shown.status === "installed";
  const version = imageTag(shown.installedImage ?? shown.image);
  const newVersion = shown.updateAvailable ? imageTag(shown.image) : null;
  const screenshot = detail?.screenshots[0] ?? shown.heroImageUrl;
  const facts = [
    { k: "Version", v: version },
    { k: "Web address", v: webAddressLabel(openUrl) ?? (shown.webUiPort ? `Port ${shown.webUiPort}` : null) },
    { k: "Source", v: shown.sourceName },
  ].filter((fact): fact is { k: string; v: string } => Boolean(fact.v));

  return (
    <div className="flex min-h-0 flex-1 gap-6 overflow-y-auto px-7 py-[26px]">
      <div className="flex min-w-0 flex-1 flex-col gap-5">
        <div className="flex items-center gap-5">
          <span className="rounded-[30px] shadow-[0_6px_18px_rgba(0,0,0,0.12)]">
            <StoreLogo app={shown} size={104} />
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="truncate text-[32px] leading-tight font-extrabold tracking-[-0.02em]">{shown.name}</h1>
            <span className="truncate text-[15px] font-semibold text-fg-2">{sourceLine(shown)}</span>
          </div>
        </div>

        {operation && busy ? (
          <OperationCard app={shown} operation={operation} onBackground={onBack} />
        ) : (
          <section aria-label={`About ${shown.name}`} className={CARD}>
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
            <p className="text-[15px] font-medium whitespace-pre-line text-fg-2">{detail?.note || shown.description}</p>
            <div className="flex flex-wrap gap-2.5">
              {installed ? (
                <>
                  {openUrl ? (
                    <a href={openUrl} target="_blank" rel="noreferrer" className={PRIMARY}>
                      Open
                    </a>
                  ) : null}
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
                  <button type="button" onClick={onInstall} disabled={!detail} className={PRIMARY}>
                    {failed ? "Try again" : "Install"}
                  </button>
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

      <aside className="hidden w-[300px] shrink-0 flex-col gap-3.5 @3xl/store:flex">
        {screenshot ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={screenshot}
            alt={`${shown.name} preview`}
            className="h-[180px] w-full rounded-[20px] bg-surface-2 object-cover"
          />
        ) : null}
        {facts.length > 0 ? (
          <dl className="flex flex-col gap-2.5 rounded-[20px] bg-surface px-[18px] py-4 shadow-[var(--shadow-hairline)]">
            {facts.map((fact) => (
              <div key={fact.k} className="flex justify-between gap-3 text-sm">
                <dt className="font-semibold text-fg-2">{fact.k}</dt>
                <dd className="min-w-0 truncate text-right font-bold">{fact.v}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </aside>
    </div>
  );
}
