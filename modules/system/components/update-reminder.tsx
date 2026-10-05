"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { useUpdateReminder } from "@/modules/system/hooks/useUpdateReminder";

const DOCKER_UPDATE_COMMAND = "docker compose pull && docker compose up -d";

type UpdateReminderBarProps = {
  currentVersion: string | null;
  latestVersion: string;
  canSelfUpdate: boolean;
  isApplying: boolean;
  error: string | null;
  onLater: () => void;
  onDetails: () => void;
  onUpdate: () => void;
};

/** Floating bar above the dock, in the same style as the uninstall confirmation. */
export function UpdateReminderBar({
  currentVersion,
  latestVersion,
  canSelfUpdate,
  isApplying,
  error,
  onLater,
  onDetails,
  onUpdate,
}: UpdateReminderBarProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Homeio update available"
      // Floats just above the taskbar, centred on the apps island.
      // Centred by margins, not translate: homeio-in animates `translate`.
      className="animate-homeio-in fixed inset-x-0 bottom-[92px] z-[340] mx-auto w-[min(calc(100vw-24px),36rem)] font-sans text-fg"
    >
      <div className="overflow-hidden rounded-[22px] border border-glass-edge bg-glass-strong shadow-[var(--shadow-float)] backdrop-blur-[30px] backdrop-saturate-[1.8]">
        {/* On a phone the buttons wrap under the text instead of squeezing it. */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 p-3.5">
          <div className="flex min-w-0 flex-1 basis-56 items-center gap-3">
            <HomeioIcon name="update" size={42} />
            <div className="min-w-0">
              <p className="truncate text-[15px] font-extrabold">Homeio {latestVersion} is ready</p>
              {currentVersion ? (
                <p className="truncate text-[13px] font-semibold text-fg-2">You have {currentVersion}</p>
              ) : null}
            </div>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onLater}
              disabled={isApplying}
              className="h-[34px] rounded-full px-3.5 text-[13px] font-bold text-fg-2 transition-colors hover:bg-hover hover:text-fg disabled:opacity-50"
            >
              Later
            </button>
            <button
              type="button"
              onClick={onDetails}
              disabled={isApplying}
              className="h-[34px] rounded-full bg-surface-2 px-3.5 text-[13px] font-bold transition-colors hover:bg-surface-3 disabled:opacity-50"
            >
              Details
            </button>
            {canSelfUpdate ? (
              <button
                type="button"
                onClick={onUpdate}
                disabled={isApplying}
                className="h-[34px] rounded-full bg-accent-fill px-4 text-[13px] font-extrabold text-white transition-colors hover:bg-accent-hover disabled:opacity-60"
              >
                {isApplying ? "Starting…" : "Update now"}
              </button>
            ) : null}
          </div>
        </div>

        {!canSelfUpdate ? (
          <div className="border-t border-hairline px-4 py-2.5 text-[13px] font-medium text-fg-2">
            Running in Docker: update from the folder with your compose file with{" "}
            <code className="rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-fg">
              {DOCKER_UPDATE_COMMAND}
            </code>
          </div>
        ) : null}

        {error ? (
          <div className="border-t border-hairline px-4 py-2.5">
            <p className="text-[13px] font-bold text-danger-ink">{error}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

type UpdateReminderProps = {
  /** False while the desktop is locked or in demo mode. */
  enabled: boolean;
  onOpenDetails: () => void;
};

export function UpdateReminder({ enabled, onOpenDetails }: UpdateReminderProps) {
  const reminder = useUpdateReminder({ enabled });

  if (!reminder.visible || !reminder.latestVersion) return null;

  return (
    <UpdateReminderBar
      currentVersion={reminder.currentVersion}
      latestVersion={reminder.latestVersion}
      canSelfUpdate={reminder.canSelfUpdate}
      isApplying={reminder.isApplying}
      error={reminder.error}
      onLater={reminder.later}
      onDetails={() => {
        // Settings → Updates has its own Update button; the bar would only cover it.
        reminder.later();
        onOpenDetails();
      }}
      onUpdate={() => void reminder.update()}
    />
  );
}
