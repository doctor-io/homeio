import "server-only";

import { createNotification } from "@/lib/server/modules/notifications/service";
import type { SystemMetricsSnapshot } from "@/lib/shared/contracts/system";

type Battery = Pick<SystemMetricsSnapshot["battery"], "hasBattery" | "acConnected" | "percent" | "isCharging">;
type Notify = (input: Parameters<typeof createNotification>[0]) => Promise<unknown>;

const LOW_BATTERY_PERCENT = 20;
const RECOVERY_PERCENT = 25;

/** One alert per outage and one low-battery warning per discharge, with
 * hysteresis so readings hovering around 20% do not repeatedly notify.
 * Missing sensors must not be interpreted as a power failure.
 */
export function createBatteryAlerts(notify: Notify = createNotification) {
  let lastAc: boolean | null = null;
  let lowNotified = false;
  let checking = false;

  return async function check(battery: Battery) {
    if (checking || !battery.hasBattery || battery.acConnected === null) return;
    checking = true;
    try {
      if (lastAc === true && battery.acConnected === false) {
        await notify({
          title: "Server is running on battery",
          body: "External power was disconnected. Check the power supply.",
          kind: "info",
          category: "maintenance",
        });
      }
      lastAc = battery.acConnected;
      if (battery.acConnected === true || battery.isCharging || (battery.percent !== null && battery.percent >= RECOVERY_PERCENT)) {
        lowNotified = false;
      }
      if (
        battery.acConnected === false &&
        !battery.isCharging &&
        !lowNotified &&
        battery.percent !== null &&
        Number.isFinite(battery.percent) &&
        battery.percent >= 0 &&
        battery.percent <= LOW_BATTERY_PERCENT
      ) {
        await notify({
          title: "Server battery is low",
          body: `Battery remaining: ${Math.round(battery.percent)}%. Connect external power to avoid an unexpected shutdown.`,
          kind: "error",
          category: "maintenance",
        });
        lowNotified = true;
      }
    } finally {
      checking = false;
    }
  };
}
