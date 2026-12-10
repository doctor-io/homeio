import type { SystemBackupSummary, SystemFeatureAvailability } from "@/lib/shared/contracts/system";


export const ONBOARDING_FIRST_STEP = 1;
export const ONBOARDING_LAST_STEP = 6;

export type OnboardingStepNumber = 1 | 2 | 3 | 4 | 5 | 6;

/**
 * `upgrade` is an install made before the first-run wizard existed (1.x): its
 * row carries a NULL `onboarding_state`. It gets the short "what is new in 2.0"
 * flow once, not the account and clock steps. `not_applicable` is a value this
 * version does not know, which must never trap anyone behind a setup screen.
 */
export type OnboardingStatus = "not_applicable" | "upgrade" | "pending" | "complete";

/** The system part of an update that 2.0 applies itself after an older updater (see system-finish.ts). */
export type SystemFinishState = "not_needed" | "running" | "done" | "failed";

export type OnboardingState = {
  status: OnboardingStatus;
  step: OnboardingStepNumber;
  timezone: string | null;
  defaultStorageRoot: string | null;
  completedAt: string | null;
};

export type OnboardingProgressInput = {
  step: OnboardingStepNumber;
  timezone?: string | null;
  defaultStorageRoot?: string | null;
};

export function isOnboardingStepNumber(value: unknown): value is OnboardingStepNumber {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= ONBOARDING_FIRST_STEP &&
    value <= ONBOARDING_LAST_STEP
  );
}

/**
 * The single place that decides whether a user is sent to the wizard: a new
 * install part-way through it, or a 1.x install that has not seen the 2.0 flow.
 * Anything else falls through to the desktop.
 */
export function shouldEnterSetup(status: OnboardingStatus): boolean {
  return status === "pending" || status === "upgrade";
}

/** Backups the first-run wizard can restore from: on this server, and on each USB disk. */
export type SetupBackupSources = {
  availability: SystemFeatureAvailability;
  server: SystemBackupSummary[];
  usb: { driveId: string; name: string; backups: SystemBackupSummary[] }[];
};

export type SetupRestoreRequest =
  | { source: "server"; backupId: string }
  | { source: "usb"; driveId: string; backupId: string };
