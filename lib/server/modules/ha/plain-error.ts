import "server-only";

import { HaActionError } from "./action-error";
import { BootstrapError } from "./bootstrap-transport";
import { HaExternalDependencyError } from "./preflight-collector";
import { HaRoleError } from "./runtime";
import { HaSetupRejectedError } from "./setup-transport";
import { ClusterStateError } from "./state";

/**
 * One place that turns a backup-computer (HA) failure into words a person
 * can act on: what stopped, why, and what to do next. Known, safe errors
 * keep their exact message (app names and app folders the user already
 * sees are fine). Anything unknown is described by operation only — raw
 * error text can carry paths or secrets and never reaches the screen.
 * The bottom toast shows this message exactly as returned here.
 */
export type PlainHaError = {
  message: string;
  code: string;
  status: number;
  /** Exact sub-reason code when known (also inside the message). */
  reason?: string;
  fields?: { field: string; message: string }[];
};

/** Plain explanation + next step per exact conflict sub-reason. Reasons
 * not listed still surface verbatim in the message and log — never a
 * bare "conflict" again. */
const CONFLICT_PLAIN: Record<string, string> = {
  "peer-checkpoint-pending":
    "the backup computer still has an unfinished copy from an earlier attempt and it could not be cleared automatically " +
    "(for example a copy is still running there). Wait for it to finish, check Backup computer status on both computers, " +
    "then press Copy latest data now again. Do not reset either computer",
  "peer-checkpoint-status-invalid":
    "the backup computer answered with a copy status Homeio could not verify. " +
    "Check both computers run the same Homeio version, refresh Backup computer settings on both, then try again",
  "recipient-checkpoint-pending":
    "this computer still has an unfinished copy from an earlier attempt. " +
    "Check Backup computer status on both computers and wait for it to settle, then try again. Do not reset either computer",
  "recipient-previous-checkpoint-mismatch":
    "the two computers disagree about which copy was last finished, so copying stopped to protect the newer data. " +
    "Do not reset either computer; check Backup computer status and the activity log on both",
  "recipient-same-checkpoint":
    "this copy was already received. Refresh Backup computer settings on both computers, then try again",
  "plan-digest-mismatch":
    "the saved copy setup (which folders are copied) differs between the two computers — " +
    "for example an app was installed after approval and only one computer updated its setup. " +
    "Refresh Backup computer settings on both computers so both pick up the same folders, then try again. Do not reset either computer",
  "dataset-offers-mismatch":
    "the list of folders to copy does not match the saved setup on the backup computer. " +
    "Refresh Backup computer settings on both computers, then try again. Do not reset either computer",
  "app-not-stopped":
    "an app did not stop in time, so its data could still be changing. " +
    "Check the app in Homeio, stop it, then copy again. Nothing was copied",
  "app-state-unknown":
    "an app is in an unknown, paused or changing state, so its data cannot be copied safely. " +
    "Check the app in Homeio and wait until it is fully running or stopped, then copy again. Nothing was copied",
  "app-operation-failed":
    "stopping or starting an app failed. Check the app in Homeio and its logs, fix it, then copy again",
  "app-operation-timeout":
    "stopping or starting an app took too long. Check the app in Homeio, then copy again",
  "app-operation-missing":
    "Homeio lost track of an app stop/start operation. Check the app in Homeio, wait a few seconds, then copy again",
  "tunnel-other-connectors":
    "another computer is also running the Cloudflare tunnel, so copying stopped to avoid two live copies. " +
    "Turn the tunnel off on the other computer, then copy again",
  "tunnel-state-unknown":
    "Homeio could not check the Cloudflare tunnel state. Check Docker is running, then copy again. Nothing was copied",
  "tunnel-stop-failed":
    "the Cloudflare tunnel did not stop, so copying stopped to avoid two live copies. Check the tunnel in Settings, then copy again",
  "external-dependency-config-missing":
    "the saved copy setup could not be read, so Homeio cannot prove every app folder would be copied. " +
    "Refresh Backup computer settings, finish steps 1 and 2 if needed, then copy again. Nothing was copied or stopped",
  "not-primary":
    "this computer is not the main computer right now, so it cannot copy data to the backup computer. " +
    "Copy from the main computer instead",
  "operation-in-progress":
    "another switching/copying operation is already in progress. Wait for it to finish, then try again",
  "peer-not-member":
    "the other computer is not a member of this pair in the saved setup. Check Backup computer settings on both computers. Do not reset either computer",
  "checkpoint-set-digest-mismatch":
    "the copy summary did not match the data that was captured, so copying stopped to protect the backup. " +
    "Try copying again; if it repeats, check the activity log on both computers",
  "checkpoint-receipt-mismatch":
    "the signed copy receipt did not match the saved setup or the last finished copy, so the backup computer refused it. " +
    "Refresh Backup computer settings on both computers, then copy again. Do not reset either computer",
  "source-root-missing":
    "a folder that should be copied is not in the saved setup. Refresh Backup computer settings on both computers, then copy again",
  "staging-root-missing":
    "the backup computer has no staging folder saved for a copied folder. Refresh Backup computer settings on both computers, then copy again",
  "dataset-summary-mismatch":
    "the copied data did not match its summary, so it was not accepted. Copy again; if it repeats, check the activity log on both computers",
  "control-peer-mismatch":
    "the other computer's answer did not match this pair (identity, generation or membership). " +
    "Check both computers run the same Homeio version and show the same pair in Backup computer settings. Do not reset either computer",
  "control-peer-untrusted":
    "the other computer is not in this pair's trusted list. Check Backup computer settings on both computers. Do not reset either computer",
  "local-endpoint-missing":
    "this computer's own backup-computer address is not set. Set HOMEIO_HA_LISTEN_HOST to this computer's LAN/Tailscale IP address and restart Homeio once, then try again",
  "switch-grant-mismatch":
    "the signed switch grant did not match the two computers' saved pairing, generation or final copy, " +
    "so switching stopped before ownership moved. Check both computers run the same Homeio version, " +
    "copy the latest data once, then switch again. Do not reset either computer",
  "peer-rejected":
    "the other computer turned the request away without a reason code. " +
    "Check its Homeio logs and Backup computer status, then try again. Do not reset either computer",
  "receive-capacity":
    "the backup computer does not have enough free space for this copy (Homeio keeps a safety reserve), " +
    "or its holding folder is not on a supported local disk. Free up space on the backup computer, then copy again. Nothing was copied",
  "inventory-helper-missing":
    "this Homeio install is missing its copy-checking helper (scripts/ha-file-inventory.py), " +
    "so copying cannot start. Update or reinstall Homeio on this computer (Docker: rebuild/pull the image), then copy again. Nothing was copied",
  "inventory-blocked":
    "a file or folder being copied changed while it was checked, or has a type Homeio cannot copy safely " +
    "(a link, a special file, or extra permissions — app data folders can contain these). " +
    "Wait for apps to settle, then copy again; if it repeats, check the activity log. Nothing was copied",
  "stage-database-failed":
    "the backup computer could not prepare its checking copy of the Homeio database. " +
    "Check PostgreSQL is running on the backup computer and both computers run the same Homeio version, then copy again. " +
    "The unfinished copy is cleared automatically on the next Copy. Do not reset either computer",
  "checkpoint-journal-conflict":
    "the backup computer's copy record did not match this copy. Press Copy latest data now again — " +
    "an unfinished copy is cleared automatically. Do not reset either computer",
  "dataset-stream-conflict":
    "copying a folder stopped because its contents changed or did not match their summary while copying. " +
    "Wait for apps to settle, then copy again. The unfinished copy is cleared automatically",
  "dataset-transfer-conflict":
    "the folder copy connection between the computers failed or was turned away. " +
    "Check both computers are on and on the same home or Tailscale network, then copy again. " +
    "The unfinished copy is cleared automatically",
  "database-bundle-conflict":
    "the Homeio database copy could not be made or checked safely. Check both computers run the same Homeio version, then copy again",
  "database-restore-conflict":
    "the backup computer could not check the copied Homeio database against its apps and folders. " +
    "Check both computers run the same Homeio version and the same app folders exist, then copy again",
  "photo-compatibility":
    "photo data in the copy does not match this computer's photo setup, so it was not accepted. " +
    "Check photo settings on both computers, then copy again",
  "apply-timeout":
    "applying the verified copy on the backup computer took too long, so it was stopped instead of looking stuck. " +
    "The checked copy is saved there; check disk space and speed on the backup computer, then press Copy latest data now again. " +
    "Do not reset either computer",
  "copy-request-not-main":
    "the other computer is not the main computer right now, so it cannot start a copy. " +
    "Check Backup computer status on both computers; copying starts from whichever computer is main. Nothing was copied",
  "copy-request-not-backup":
    "this computer is not the backup computer right now, so it cannot ask the other computer to copy. " +
    "Use Copy latest data now on the main computer instead. Nothing was copied",
  "replication-interval-invalid":
    "the copy interval must be a whole number of minutes from 1 to 60, or Off. Nothing was changed",
  "activation-app-registry-unreadable":
    "the copied app list could not be read on this computer, so apps were not started. " +
    "Check PostgreSQL is running here and both computers run the same Homeio version, then switch again",
  "activation-deleted-app-container":
    "an app deleted on the main computer still has a container here that Docker would not remove. " +
    "Check Docker on this computer, remove that app's container, then switch again",
  "activation-app-compose-missing":
    "an installed app has no compose file in the copied app settings, so it cannot be started here. " +
    "Copy the latest data again from the main computer, then switch",
  "activation-app-compose-unreadable":
    "an installed app's compose file could not be read here, so it cannot be started. " +
    "Check the app settings on the main computer, copy again, then switch",
  "app-image-missing":
    "an installed app's Docker image is not on this computer and could not be downloaded, " +
    "so the backup computer would not be able to start that app. Check the internet connection and the app, then copy again",
  "app-image-pull-failed":
    "downloading an installed app's Docker image failed, so the backup computer would not be able to start that app. " +
    "Check the internet connection and the app's image name, then copy again",
  "app-image-archive-missing":
    "a copied app image archive is missing on this computer, so that app cannot be started here. " +
    "Copy the latest data again from the main computer, then switch",
  "app-image-archive-mismatch":
    "a copied app image archive did not match its checked summary, so it was not loaded. " +
    "Copy the latest data again from the main computer, then switch",
  "app-image-verify-failed":
    "a copied app image did not verify as the exact image from the main computer, so switching stopped. " +
    "Copy the latest data again, then switch",
  "app-volume-archive-failed":
    "archiving an app's Docker volume failed, so that app's data would not be on the backup computer. " +
    "Check Docker on this computer and the app, then copy again",
  "app-volume-restore-failed":
    "restoring an app's Docker volume on this computer failed, so switching stopped before apps started. " +
    "Check Docker on this computer, then switch again",
  "app-volume-archive-missing":
    "a copied app volume archive is missing on this computer. Copy the latest data again from the main computer, then switch",
  "app-volume-archive-mismatch":
    "a copied app volume archive did not match its checked summary, so it was not restored. " +
    "Copy the latest data again from the main computer, then switch",
  "docker-archive-failed":
    "Docker could not export or load an app image/volume archive. Check Docker is running on both computers, then try again",
  "app-compose-unreadable":
    "an installed app's compose file could not be read, so its images and volumes cannot be copied. Fix the app, then copy again",
  "config-missing":
    "backup-computer setup is not saved on this computer yet. Finish steps 1 and 2 in Settings on both computers, then try again",
};

function clusterStatePlain(error: ClusterStateError, operation: string): PlainHaError {
  const message =
    error.code === "busy"
      ? `${operation} could not start because another backup task is using the saved setup. ` +
        "Wait a few seconds, then try again. Nothing was changed."
      : error.code === "missing"
        ? `${operation} cannot run because backup-computer setup is not finished on this computer. ` +
          "Finish steps 1 and 2 in Settings on both computers, then try again."
        : error.code === "unsafe-path"
          ? `${operation} stopped because a folder it needs is missing or is not safe to use. ` +
            "Check the app, files and backup folders still exist on this computer, then try again. Nothing was copied."
          : error.code === "invalid"
            ? `${operation} stopped because the saved setup on the two computers does not match. ` +
              "Nothing was changed. Check both computers run the same Homeio version, refresh this page on both, then try again. Do not reset either computer."
            : conflictMessage(error, operation);
  return {
    message, code: `ha_${error.code.replaceAll("-", "_")}`, status: 409,
    reason: error.reason,
  };
}

function conflictMessage(error: ClusterStateError, operation: string): string {
  const explained = CONFLICT_PLAIN[error.reason];
  const detail = error.detail ? ` (${error.detail})` : "";
  if (explained) {
    return `${operation} stopped: ${explained}.${detail} [reason: ${error.reason}]`;
  }
  return `${operation} stopped because a backup-computer safety check failed${detail}. ` +
    "Nothing was changed or copied. Check both computers are on, refresh Backup computer " +
    "settings on both, wait a few seconds, then try again. Do not reset either computer. " +
    `[reason: ${error.reason}]`;
}

function errnoPlain(error: unknown, operation: string): PlainHaError | null {
  const errno = (error as NodeJS.ErrnoException | null)?.code;
  if (errno === "ECONNREFUSED" || errno === "ETIMEDOUT" || errno === "EHOSTUNREACH" ||
      errno === "ENETUNREACH" || errno === "ECONNRESET" || errno === "EPIPE") {
    return {
      message: `${operation} could not reach the other computer. Check it is on, ` +
        "check its address in step 2, and check both computers are on the same home or Tailscale network, then try again.",
      code: "ha_unreachable", status: 409,
    };
  }
  if (errno === "ENOSPC") {
    return {
      message: `${operation} stopped because this computer is out of storage space. ` +
        "Free up space, then try again. Nothing was copied.",
      code: "ha_no_space", status: 409,
    };
  }
  if (errno === "EACCES" || errno === "EPERM") {
    return {
      message: `${operation} stopped because Homeio is not allowed to use a folder it needs. ` +
        "Check the app, files and backup folders belong to Homeio, then try again. Nothing was copied.",
      code: "ha_no_permission", status: 409,
    };
  }
  if (errno === "ENOENT") {
    return {
      message: `${operation} stopped because something it needs is missing on this computer ` +
        "(for example Docker or a folder). Check Docker is running and the app and files folders exist, then try again.",
      code: "ha_missing", status: 409,
    };
  }
  return null;
}

/** `operation` starts the sentence, e.g. "Copying the latest data". */
export function plainHaError(error: unknown, operation: string): PlainHaError {
  if (error instanceof HaActionError) {
    return {
      message: error.message, code: "ha_field_error",
      status: error.status, fields: error.fields,
    };
  }
  if (error instanceof HaRoleError) {
    return { message: error.message, code: error.code, status: error.statusCode };
  }
  if (error instanceof Error && error.name === "HaActivationUnavailableError") {
    return { message: error.message, code: "ha_activation_unavailable", status: 503 };
  }
  if (error instanceof HaExternalDependencyError) {
    return { message: error.message, code: error.code, status: error.statusCode };
  }
  if (error instanceof HaSetupRejectedError) {
    const message =
      error.reason === "consent-required"
        ? "The backup computer has not allowed automatic setup, so nothing was set up. " +
          "On the backup computer, open Settings step 2 and press Allow automatic setup, then try again here."
        : error.reason === "invitation-mismatch"
          ? "The other computer answered, but for a different joining code, so nothing was set up. " +
            "Check both computers show the same pairing in step 2. If they disagree, cancel and pair again with a new code."
          : error.reason === "unreachable"
            ? "Homeio could not reach the other computer, or the computer that answered is not the paired one. " +
              "Check the other computer is on, check its address, and check both computers are on the same home or Tailscale network, then try again."
            : "The other computer said no to automatic setup, so nothing was changed. " +
              "Check the status on both computers, then try again.";
    return { message, code: "ha_setup_rejected", status: 409 };
  }
  if (error instanceof BootstrapError) {
    const tried = error.endpoint
      ? `${error.endpoint.host}:${error.endpoint.port}`
      : "the address entered";
    const message =
      error.code === "unreachable"
        ? `Joining could not reach the main computer at ${tried} — nothing answered there, ` +
          "so nothing was joined. Check that is the main computer's IP address (not this " +
          "computer's own address), check the main computer is on and showing a fresh join " +
          `code, and check port ${error.endpoint?.port ?? 47821} is not blocked by a firewall ` +
          "on the main computer. Then fix the address and join again."
        : error.code === "outcome-unknown"
          ? `Homeio sent the join request to ${tried} but did not get an answer, so it does ` +
            "not know if joining worked. Check the main computer, step 2, before trying " +
            "again. Do not reset either computer."
          : error.code === "rejected" && error.reason === "certificate"
            ? `The computer at ${tried} answered, but it is not the main computer that made ` +
              "this join code, so nothing was joined. Check the main computer's IP address " +
              "in step 1 — it may be this computer's own address, or the backup computer's " +
              "address — then join again."
            : error.code === "rejected" && error.reason === "own-code"
              ? "That join code was made on this computer, so this computer cannot join with " +
                "it. On the backup computer, enter this computer's IP address and paste the " +
                "code there instead."
              : error.code === "rejected"
                ? `The main computer at ${tried} said no to this joining code, so nothing was ` +
                  "joined. Make a new code on the main computer and try again within 10 minutes."
                : `${operation} could not start waiting at ${tried}. Check that address ` +
                  "belongs to this computer and the port is free, then create a new join code.";
    return { message, code: `ha_${error.code.replaceAll("-", "_")}`, status: 409 };
  }
  if (error instanceof ClusterStateError) return clusterStatePlain(error, operation);
  const errno = errnoPlain(error, operation);
  if (errno) return errno;
  return {
    message: `${operation} did not finish. Homeio hit an unexpected problem, so it stopped to keep your data safe. ` +
      "Wait a few seconds and try again. If it keeps happening, check the activity log below and the Homeio logs.",
    code: "internal_error", status: 500,
  };
}
