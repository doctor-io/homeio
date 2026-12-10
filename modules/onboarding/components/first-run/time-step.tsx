"use client";

import type { DiskDevice, DiskListResponse } from "@/lib/shared/contracts/disks";
import { cn } from "@/lib/utils";
import type { FirstRunAnswers } from "@/modules/onboarding/components/first-run/first-run-model";
import {
  ChoiceCard,
  RISE_340,
  StepError,
  StepFooter,
  WIZARD_FIELD,
  WizardField,
  errorMessage,
} from "@/modules/onboarding/components/first-run/wizard-parts";
import { fetchSystemPreferencesRequest, saveSystemPreferencesRequest } from "@/modules/settings/hooks/backend/api";
import { useEffect, useState } from "react";

type StorageOption = { mountpoint: string; name: string; detail: string; free: string; system: boolean };

function detectedZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function allTimeZones(detected: string) {
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf("timeZone");
  } catch {
    zones = [];
  }
  return zones.includes(detected) ? zones : [detected, ...zones];
}

function clock(timeZone: string) {
  try {
    return new Intl.DateTimeFormat(undefined, { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
  } catch {
    return "";
  }
}

function size(bytes: number | null) {
  if (!bytes || bytes <= 0) return "Size unknown";
  return bytes >= 1e12 ? `${(bytes / 1e12).toFixed(1)} TB` : `${Math.round(bytes / 1e9)} GB`;
}

/** Writable mounted partitions: where app data could live. */
export function storageOptions(disks: DiskDevice[]): StorageOption[] {
  return disks.flatMap((disk) =>
    disk.partitions
      // Real folders only ([SWAP] is not one); /boot and the EFI partition belong to the system.
      // In Docker, lsblk reports the files Docker mounts (/etc/resolv.conf, /etc/hosts) as mountpoints.
      .filter((partition) => partition.mountpoint?.startsWith("/") && !partition.ro && !/^\/(boot|efi|etc)(\/|$)/.test(partition.mountpoint))
      .map((partition) => {
        const system = partition.mountpoint === "/";
        return {
          mountpoint: partition.mountpoint as string,
          name: system ? "System disk" : partition.label || disk.model || disk.name,
          detail: [partition.name, partition.fstype, system ? "next to the system" : partition.mountpoint].filter(Boolean).join(" · "),
          free: size(partition.sizeBytes),
          system,
        };
      }),
  );
}

export function TimeStep({
  next,
  onBack,
  onDone,
}: {
  next: string;
  /** None: the step before is the account, which can't be made again. */
  onBack?: () => void;
  onDone: (answers: FirstRunAnswers, saved: { timezone: string | null; defaultStorageRoot: string | null }) => Promise<void>;
}) {
  const detected = detectedZone();
  const [zone, setZone] = useState(detected);
  const [options, setOptions] = useState<StorageOption[] | null>(null);
  const [root, setRoot] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/system/disks")
      .then((response) => (response.ok ? (response.json() as Promise<{ data: DiskListResponse }>) : null))
      .then((json) => {
        if (cancelled) return;
        const found = storageOptions(json?.data?.disks ?? []);
        setOptions(found);
        // Prefer a separate disk: app data on the system disk can fill it.
        setRoot((current) => current || (found.find((option) => !option.system) ?? found[0])?.mountpoint || "");
      })
      .catch(() => !cancelled && setOptions([]));
    return () => {
      cancelled = true;
    };
  }, []);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      // The clock is set for real; the setup record only remembers the answer.
      const preferences = await fetchSystemPreferencesRequest();
      if (preferences.timezone !== zone) await saveSystemPreferencesRequest({ hostname: preferences.hostname, timezone: zone });
      const chosen = options?.find((option) => option.mountpoint === root);
      await onDone(
        { timezone: zone, storage: chosen ? chosen.name : root || undefined },
        { timezone: zone, defaultStorageRoot: root || null },
      );
    } catch (reason) {
      setError(errorMessage(reason, "The time zone couldn’t be set."));
      setBusy(false);
    }
  }

  return (
    <>
      <div className={cn("flex flex-col gap-3", RISE_340)}>
        <WizardField label="Time zone">
          <select className={WIZARD_FIELD} value={zone} onChange={(event) => setZone(event.target.value)}>
            {allTimeZones(detected).map((entry) => (
              <option key={entry} value={entry}>
                {entry === detected ? `${entry} — ${clock(entry)}, detected from your browser` : entry}
              </option>
            ))}
          </select>
        </WizardField>
        <span className="mt-0.5 text-sm font-bold">Where should apps keep their data?</span>
        {options === null ? (
          <p className="text-sm font-semibold text-fg-2">Looking for disks…</p>
        ) : options.length === 0 ? (
          <WizardField label="Folder" hint="No disks were found here, which is normal in Docker. Type a folder, or skip this.">
            <input className={WIZARD_FIELD} value={root} placeholder="/DATA" onChange={(event) => setRoot(event.target.value)} />
          </WizardField>
        ) : (
          <div role="radiogroup" aria-label="Where apps keep their data" className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {options.map((option) => (
              <ChoiceCard
                key={option.mountpoint}
                checked={root === option.mountpoint}
                onSelect={() => setRoot(option.mountpoint)}
                icon={option.system ? "disk-nvme" : "hdd"}
                title={option.name}
                detail={option.detail}
                extra={option.free}
              />
            ))}
          </div>
        )}
        {error ? <StepError>{error}</StepError> : null}
      </div>
      <StepFooter next={next} onNext={() => void save()} busy={busy} onBack={onBack} />
    </>
  );
}
