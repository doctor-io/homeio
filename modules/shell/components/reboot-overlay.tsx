"use client";

import type { HomeioIconName } from "@/components/icons/icon-assets";
import { StatusScreen } from "./status-screen";

type RebootOverlayProps = {
  action: "reboot" | "restart" | "shutdown" | "factory-reset" | "restore" | "update";
  phase: "starting" | "waiting" | "reconnecting";
};

const PHASE_COPY: Record<
  RebootOverlayProps["action"],
  Record<RebootOverlayProps["phase"], { title: string; description: string }>
> = {
  reboot: {
    starting: {
      title: "Starting reboot…",
      description:
        "Homeio has accepted the reboot request and is preparing to restart the server.",
    },
    waiting: {
      title: "Waiting for server to restart…",
      description:
        "The server is restarting now. This page will reconnect automatically when Homeio is available again.",
    },
    reconnecting: {
      title: "Reconnecting to Homeio…",
      description:
        "Homeio is back online. Restoring your session and refreshing live system data.",
    },
  },
  restart: {
    starting: {
      title: "Restarting Homeio…",
      description: "Homeio is saving its settings and restarting. Your apps keep running.",
    },
    waiting: {
      title: "Restarting Homeio…",
      description: "Back in about 30 seconds. This page reconnects by itself, and your apps keep running.",
    },
    reconnecting: {
      title: "Reconnecting to Homeio…",
      description: "Homeio is back. Restoring your session and refreshing live system data.",
    },
  },
  shutdown: {
    starting: {
      title: "Starting shutdown…",
      description:
        "Homeio accepted the shutdown request and is preparing to power the machine off.",
    },
    waiting: {
      title: "Waiting for server to come back…",
      description:
        "The machine is powered off or still booting. This page will reconnect automatically after the server is started again.",
    },
    reconnecting: {
      title: "Reconnecting to Homeio…",
      description:
        "The server is reachable again. Restoring your session and refreshing live system data.",
    },
  },
  "factory-reset": {
    starting: {
      title: "Starting factory reset…",
      description:
        "Homeio is stopping containers, clearing Docker state, resetting the database, and wiping /DATA before rebooting.",
    },
    waiting: {
      title: "Applying factory reset…",
      description:
        "The server is still running the reset workflow. This page will reconnect automatically when Homeio is available again.",
    },
    reconnecting: {
      title: "Reconnecting to Homeio…",
      description:
        "The reset workflow is complete. Checking whether Homeio is ready for login again.",
    },
  },
  restore: {
    starting: {
      title: "Starting restore…",
      description:
        "Homeio accepted the restore request and is preparing a full replacement of your data and database.",
    },
    waiting: {
      title: "Applying backup restore…",
      description:
        "The restore is running now. This page will reconnect automatically when Homeio becomes available again.",
    },
    reconnecting: {
      title: "Reconnecting to Homeio…",
      description:
        "The restored system is back online. Verifying your session and refreshing live state.",
    },
  },
  update: {
    starting: {
      title: "Starting Homeio update…",
      description:
        "Homeio accepted the update request and is starting the updater in the background.",
    },
    waiting: {
      title: "Applying Homeio update…",
      description:
        "The updater is rebuilding Homeio. On a small server this can take 30 minutes or more. Don't restart or turn off the server: this page reconnects by itself when Homeio is back.",
    },
    reconnecting: {
      title: "Reconnecting to Homeio…",
      description:
        "The updated Homeio service is back online. Restoring your session and refreshing live system data.",
    },
  },
};

const ILLUSTRATION: Record<RebootOverlayProps["action"], HomeioIconName> = {
  reboot: "homeio-box",
  restart: "homeio-box",
  shutdown: "homeio-box",
  "factory-reset": "homeio-box",
  restore: "backup",
  update: "update",
};

const ORDER: RebootOverlayProps["phase"][] = ["starting", "waiting", "reconnecting"];

/** Three steps, one per phase, so the screen shows how far along it is. */
const STEP_LABELS: Record<RebootOverlayProps["action"], [string, string, string]> = {
  reboot: ["Stopping apps and saving settings", "Restarting the server", "Starting apps"],
  restart: ["Saving settings", "Restarting Homeio", "Reconnecting"],
  shutdown: ["Stopping apps and saving settings", "Switched off, waiting for it to start", "Starting apps"],
  "factory-reset": ["Stopping apps", "Erasing data and settings", "Starting fresh"],
  restore: ["Stopping apps", "Restoring your backup", "Starting apps"],
  update: ["Downloading the update", "Installing and restarting", "Starting apps"],
};

export function RebootOverlay({ action, phase }: RebootOverlayProps) {
  const copy = PHASE_COPY[action][phase];
  const current = ORDER.indexOf(phase);
  const isOff = action === "shutdown" && phase === "waiting";

  return (
    <StatusScreen
      title={isOff ? "Homeio is off" : copy.title}
      body={
        isOff
          ? "It is safe to unplug it. Press the power button on the box to start it again; this page reconnects by itself."
          : copy.description
      }
      illustration={isOff ? "power-off" : ILLUSTRATION[action]}
      dimmed={isOff}
      steps={
        isOff
          ? undefined
          : STEP_LABELS[action].map((label, index) => ({
              label,
              state: index < current ? "done" : index === current ? "now" : "later",
            }))
      }
    />
  );
}
