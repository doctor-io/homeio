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
  fields?: { field: string; message: string }[];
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
            : `${operation} cannot run right now because the two computers do not agree on the current setup, ` +
              "or another backup task is still running. Nothing was changed. Check both computers are on, " +
              "wait a few seconds, refresh this page, then try again. Do not reset either computer.";
  return { message, code: `ha_${error.code.replaceAll("-", "_")}`, status: 409 };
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
    const message =
      error.code === "outcome-unknown"
        ? "Homeio does not know if joining worked. Check the main computer before trying again. Do not reset either computer."
        : error.code === "rejected"
          ? "The main computer said no to this joining code. Make a new code on the main computer and try again within 10 minutes."
          : `${operation} could not reach the other computer. Check both computers are on and on the same home or Tailscale network, then try again.`;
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
