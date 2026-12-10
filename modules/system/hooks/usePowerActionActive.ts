"use client";

import {
  POWER_ACTION_STATE_CHANGED_EVENT,
  readPersistedPowerActionState,
} from "@/lib/desktop/reboot-state";
import { useEffect, useState } from "react";

const readActive = () =>
  typeof window !== "undefined" && readPersistedPowerActionState(window.localStorage) !== null;

/** Whether a reboot, update or restore is under way, in this tab or another one. */
export function usePowerActionActive() {
  const [active, setActive] = useState(readActive);

  useEffect(() => {
    const sync = () => setActive(readActive());
    sync();
    window.addEventListener("storage", sync);
    window.addEventListener(POWER_ACTION_STATE_CHANGED_EVENT, sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(POWER_ACTION_STATE_CHANGED_EVENT, sync);
    };
  }, []);

  return active;
}
