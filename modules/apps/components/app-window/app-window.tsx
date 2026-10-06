"use client";

import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import { useWindowHeaderSlots } from "@/components/ui/window-leading-slot";
import { cn } from "@/lib/utils";
import { AppNetworkTab } from "@/modules/apps/components/app-window/app-network-tab";
import { AppOverview } from "@/modules/apps/components/app-window/app-overview";
import { AppSettingsTab } from "@/modules/apps/components/app-window/app-settings-tab";
import { useAppLogs } from "@/modules/apps/components/app-window/app-window-hooks";
import {
  APP_WINDOW_TABS,
  useAppWindowData,
  type AppWindowData,
  type AppWindowTab,
} from "@/modules/apps/components/app-window/app-window-model";
import { CARD, GLYPHS, InfoRow, LogPanel } from "@/modules/apps/components/app-window/app-window-parts";
import { UninstallAppDialog } from "@/modules/apps/components/uninstall-app-dialog";
import { useSharedStoreActions } from "@/modules/apps/hooks/StoreActionsContext";
import { useState } from "react";
import { createPortal } from "react-dom";

function StorageTab({ data }: { data: AppWindowData }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-[22px]">
      <div className="flex flex-col gap-0.5">
        <span className="text-[13px] font-bold text-fg-2">Where {data.name} keeps its data</span>
        <h1 className="text-[30px] leading-tight font-extrabold tracking-[-0.02em]">Storage</h1>
      </div>
      <section aria-label="Folders" className={cn(CARD, "flex flex-col px-[18px] pt-3.5 pb-1.5")}>
        <h2 className="pb-1.5 text-base font-extrabold">Folders</h2>
        {data.folders.length > 0 ? (
          data.folders.map((folder) => (
            <InfoRow
              key={`${folder.host}:${folder.container}`}
              tint="#EA7A0B"
              glyph={GLYPHS.disk}
              title={folder.host}
              hint={`Mounted at ${folder.container}`}
            />
          ))
        ) : (
          <p className="border-t border-line py-3 text-[13px] font-semibold text-fg-2">
            No folder: the app keeps nothing between restarts.
          </p>
        )}
      </section>
      <p className="text-[13px] font-semibold text-fg-2">Change the folders under Settings.</p>
    </div>
  );
}

function LogsTab({ data, onOpenTerminal }: { data: AppWindowData; onOpenTerminal: () => void }) {
  const logs = useAppLogs(data.appId, data.containerName, true);
  return (
    <div className="flex min-h-0 flex-1 flex-col px-3.5 py-3.5">
      <LogPanel
        lines={logs.lines}
        state={logs.state}
        error={data.containerName ? logs.error : "This app has no container to read from."}
        className="flex-1"
        actions={
          data.containerName ? (
            <button type="button" onClick={onOpenTerminal} className="text-[13.5px] font-bold text-[#8DB8FF] hover:underline">
              Open in Terminal
            </button>
          ) : null
        }
      />
    </div>
  );
}

/**
 * One installed app as a window, from the "App overview", "Edit an app" and
 * "Network and access" boards: its logo and tabs in the title bar, and a
 * panel per tab.
 */
export function AppWindow({
  appId,
  appName,
  tab,
  onTabChange,
  onOpenTerminal,
}: {
  appId: string;
  appName: string;
  tab: AppWindowTab;
  onTabChange: (tab: AppWindowTab) => void;
  onOpenTerminal: (containerName: string) => void;
}) {
  const slots = useWindowHeaderSlots();
  const { uninstallApp } = useSharedStoreActions();
  const [uninstalling, setUninstalling] = useState(false);
  const [uninstallError, setUninstallError] = useState<string | null>(null);
  const [uninstallPending, setUninstallPending] = useState(false);
  const data = useAppWindowData(appId, appName, () => setUninstalling(true));
  const openTerminal = () => {
    if (data.containerName) onOpenTerminal(data.containerName);
  };

  const tabs = (
    <div role="tablist" aria-label={data.name} className="flex max-w-full gap-0.5 overflow-x-auto rounded-[20px] bg-window-control p-1">
      {APP_WINDOW_TABS.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={tab === item.id}
          onClick={() => onTabChange(item.id)}
          className={cn(
            "h-8 shrink-0 rounded-2xl px-4 text-sm whitespace-nowrap",
            tab === item.id ? "bg-surface font-extrabold shadow-[0_1px_3px_rgba(17,19,24,0.12)]" : "font-semibold hover:bg-hover",
          )}
        >
          {item.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="@container/app flex h-full min-h-0 flex-col font-sans text-fg">
      {slots.leading
        ? createPortal(
            <AppTile src={data.logoUrl} size={26} className="shadow-[0_1px_3px_rgba(0,0,0,0.16)]" fallback={<HomeioIcon name="apps" size={18} />} />,
            slots.leading,
          )
        : null}
      {slots.center ? createPortal(tabs, slots.center) : <div className="flex justify-center px-3 pt-3">{tabs}</div>}

      {tab === "overview" ? <AppOverview data={data} onTab={onTabChange} onOpenTerminal={openTerminal} /> : null}
      {tab === "settings" ? <AppSettingsTab data={data} /> : null}
      {tab === "network" ? <AppNetworkTab data={data} /> : null}
      {tab === "storage" ? <StorageTab data={data} /> : null}
      {tab === "logs" ? <LogsTab key={data.containerName ?? "none"} data={data} onOpenTerminal={openTerminal} /> : null}

      <UninstallAppDialog
        open={uninstalling}
        appName={data.name}
        isSubmitting={uninstallPending}
        error={uninstallError}
        onOpenChange={(open) => {
          if (!open) {
            setUninstalling(false);
            setUninstallError(null);
          }
        }}
        onConfirm={async ({ deleteData }) => {
          setUninstallPending(true);
          setUninstallError(null);
          try {
            await uninstallApp({ appId, removeVolumes: deleteData });
            setUninstalling(false);
          } catch (failure) {
            setUninstallError(failure instanceof Error ? failure.message : "The uninstall didn’t start.");
          } finally {
            setUninstallPending(false);
          }
        }}
      />
    </div>
  );
}
