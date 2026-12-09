import "server-only";

import type { SmartDiskInfo } from "@/lib/shared/contracts/system";

/**
 * Pure rules behind the disk health alerts: given the last SMART reading of
 * each disk and what was already reported, decide which notifications to send.
 * Kept free of I/O so the thresholds and the de-duplication are easy to test.
 */

export type DiskHealthIssue = "smart-failing" | "too-hot";

export type DiskHealthAlert = {
  device: string;
  issue: DiskHealthIssue | "recovered";
  kind: "error" | "warning" | "success";
  title: string;
  body: string;
};

/** What has been reported for one disk, and when, so an alert is not repeated every sample. */
export type DiskHealthAlertState = Map<
  string,
  Partial<Record<DiskHealthIssue, number>>
>;

/** A problem still present is reported again once a day, so it is not forgotten. */
export const DISK_ALERT_REPEAT_MS = 24 * 60 * 60 * 1000;

/**
 * Spinning disks are rated to about 55–60 °C; SSDs and NVMe drives throttle at
 * about 70 °C. A disk must cool this many degrees below the limit before a new
 * alert can fire, so a disk hovering on the line does not flap.
 */
export const HDD_MAX_TEMPERATURE_C = 55;
export const SSD_MAX_TEMPERATURE_C = 70;
export const TEMPERATURE_HYSTERESIS_C = 5;

function isSolidState(disk: SmartDiskInfo) {
  const type = disk.type?.toUpperCase() ?? "";
  return type.includes("SSD") || type.includes("NVME");
}

export function maxTemperatureFor(disk: SmartDiskInfo) {
  return isSolidState(disk) ? SSD_MAX_TEMPERATURE_C : HDD_MAX_TEMPERATURE_C;
}

function describeDisk(disk: SmartDiskInfo) {
  const label = [disk.vendor, disk.name].filter(Boolean).join(" ").trim();
  return label.length > 0 ? `${label} (${disk.device})` : disk.device;
}

function isTooHot(disk: SmartDiskInfo, alreadyHot: boolean) {
  if (disk.temperatureCelsius === null) return false;
  const limit = maxTemperatureFor(disk);
  // Once reported, the disk stays "hot" until it is clearly below the limit.
  const threshold = alreadyHot ? limit - TEMPERATURE_HYSTERESIS_C : limit;
  return disk.temperatureCelsius >= threshold;
}

export function evaluateDiskHealth(
  disks: SmartDiskInfo[],
  state: DiskHealthAlertState,
  now: number,
): { alerts: DiskHealthAlert[]; state: DiskHealthAlertState } {
  const alerts: DiskHealthAlert[] = [];
  const next: DiskHealthAlertState = new Map();

  for (const disk of disks) {
    const previous = state.get(disk.device) ?? {};
    const current: Partial<Record<DiskHealthIssue, number>> = {};
    const label = describeDisk(disk);

    const failing = disk.status === "degraded";
    const hot = isTooHot(disk, previous["too-hot"] !== undefined);

    // An unreadable sample says nothing either way: keep what was reported,
    // so failing → unknown → failing does not alert twice, and failing →
    // unknown → healthy still says the disk recovered.
    if (disk.status === "unknown" && previous["smart-failing"] !== undefined) {
      current["smart-failing"] = previous["smart-failing"];
    }
    if (disk.temperatureCelsius === null && previous["too-hot"] !== undefined) {
      current["too-hot"] = previous["too-hot"];
    }

    if (failing) {
      const lastSent = previous["smart-failing"];
      if (lastSent === undefined || now - lastSent >= DISK_ALERT_REPEAT_MS) {
        alerts.push({
          device: disk.device,
          issue: "smart-failing",
          kind: "error",
          title: "Disk health warning",
          body: `${label} reports SMART status "${disk.smartStatus}". Back up its data and plan to replace it.`,
        });
        current["smart-failing"] = now;
      } else {
        current["smart-failing"] = lastSent;
      }
    }

    if (hot) {
      const lastSent = previous["too-hot"];
      // Inside the hysteresis band the disk is still "hot" (no new alert when
      // it crosses the limit again), but it is not over its rating, so the
      // daily reminder waits until it is: the message says "above".
      const overLimit = (disk.temperatureCelsius ?? 0) >= maxTemperatureFor(disk);
      if (lastSent === undefined || (now - lastSent >= DISK_ALERT_REPEAT_MS && overLimit)) {
        alerts.push({
          device: disk.device,
          issue: "too-hot",
          kind: "warning",
          title: "Disk running hot",
          body: `${label} is at ${disk.temperatureCelsius} °C, above the ${maxTemperatureFor(disk)} °C it is rated for. Check its cooling and airflow.`,
        });
        current["too-hot"] = now;
      } else {
        current["too-hot"] = lastSent;
      }
    }

    // Only a SMART failure that cleared is worth a message; a disk cooling down is not.
    if (previous["smart-failing"] !== undefined && !failing && disk.status === "healthy") {
      alerts.push({
        device: disk.device,
        issue: "recovered",
        kind: "success",
        title: "Disk health back to normal",
        body: `${label} reports a healthy SMART status again.`,
      });
    }

    if (Object.keys(current).length > 0) {
      next.set(disk.device, current);
    }
  }

  // A disk that went away (unplugged, or SMART no longer readable) keeps its
  // history, so plugging it back in does not repeat an alert sent minutes ago.
  for (const [device, issues] of state) {
    if (!disks.some((disk) => disk.device === device)) {
      next.set(device, issues);
    }
  }

  return { alerts, state: next };
}
