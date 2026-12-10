import type { HomeioIconName } from "@/components/icons/icon-assets";
import { ONBOARDING_LAST_STEP, type OnboardingStepNumber } from "@/lib/shared/contracts/onboarding";

/**
 * The first-run wizard from the canvas ("CSetup"): a handwritten Welcome, a
 * welcome card, the account, then six steps on a horizontal track, then a
 * summary. The account is created through /api/auth/register; the six steps
 * after it are the ones the server remembers (step 1–6), so a reload resumes.
 */

export type FirstRunStep =
  | "intro"
  | "welcome"
  | "restore"
  | "restoring"
  | "account"
  | "time"
  | "remote"
  | "expose"
  | "twofactor"
  | "phone"
  | "apps"
  | "backup"
  | "done";

/** Every step but the intro sits on the track; "signin" only shows as the card after restoring. */
export type TrackStep = Exclude<FirstRunStep, "intro"> | "signin";

/** Restoring is a side road off the welcome card: welcome, restore, restoring, then sign in. */
const RESTORE_ROAD: Partial<Record<FirstRunStep, [TrackStep, TrackStep]>> = {
  restore: ["welcome", "restoring"],
  restoring: ["restore", "signin"],
};

/** The numbered steps, with the dots under the track. */
export const NUMBERED: TrackStep[] = ["account", "time", "remote", "twofactor", "phone", "apps", "backup"];

/** The steps after the account, in the server's step numbers 1 to 6. */
export const SAVED_STEPS: FirstRunStep[] = ["time", "remote", "twofactor", "phone", "apps", "backup"];

export const FLOW: TrackStep[] = ["welcome", ...NUMBERED, "done"];

/**
 * After an update from 1.x (boards CUpg_*): only what 1.x never had. The
 * account, clock, first apps and phone are left out; the apps step follows a
 * started trial; two-factor and backups only show when not already set.
 */
export function upgradeSteps(state: { remoteDomain?: string; twoFactorOn: boolean; backupScheduled: boolean }): TrackStep[] {
  const steps: TrackStep[] = ["remote"];
  if (state.remoteDomain) steps.push("expose");
  if (!state.twoFactorOn) steps.push("twofactor");
  if (!state.backupScheduled) steps.push("backup");
  return steps;
}

export function serverStepFor(step: FirstRunStep): OnboardingStepNumber | null {
  const index = SAVED_STEPS.indexOf(step);
  return index === -1 ? null : ((index + 1) as OnboardingStepNumber);
}

export function stepForServer(step: number): FirstRunStep {
  const index = Math.min(Math.max(step, 1), ONBOARDING_LAST_STEP) - 1;
  return SAVED_STEPS[index] ?? "time";
}

export function nextStep(step: FirstRunStep, numbered: TrackStep[] = NUMBERED): TrackStep | null {
  if (step === "intro") return "welcome";
  if (RESTORE_ROAD[step]) return RESTORE_ROAD[step][1];
  const flow: TrackStep[] = ["welcome", ...numbered, "done"];
  const index = flow.indexOf(step);
  return index === -1 || index === flow.length - 1 ? null : flow[index + 1];
}

export function previousStep(step: FirstRunStep, numbered: TrackStep[] = NUMBERED): TrackStep | null {
  if (step === "intro") return null;
  if (RESTORE_ROAD[step]) return RESTORE_ROAD[step][0];
  const flow: TrackStep[] = ["welcome", ...numbered, "done"];
  const index = flow.indexOf(step);
  return index <= 0 ? null : flow[index - 1];
}

type StepCopy = { kicker: string; title: string; lead: string; next: string; eta: string };

export function copyFor(step: FirstRunStep, version: string, numbered: TrackStep[] = NUMBERED, upgrade = false): StepCopy {
  const n = step === "intro" ? -1 : numbered.indexOf(step);
  const kicker = n >= 0 ? `Step ${n + 1} of ${numbered.length}` : "";
  if (upgrade && step === "welcome")
    return {
      kicker: `Homeio ${version}`,
      title: "Welcome to Homeio 2.0",
      lead: "Your apps, files and settings came across. A few things are new and worth a minute.",
      next: "Set them up",
      eta: "About 2 minutes",
    };
  if (upgrade && step === "done") return { kicker: "All set", title: "Homeio 2.0 is ready", lead: "", next: "Open my desktop", eta: "Done" };
  switch (step) {
    case "welcome":
      return {
        kicker: `Homeio ${version}`,
        title: "Welcome to Homeio",
        lead: "Your apps, files and photos, on a server you own. Setup takes about three minutes.",
        next: "Get started",
        eta: "About 3 minutes",
      };
    case "restore":
      return {
        kicker: "Restore",
        title: "Restore from a backup",
        lead: "Bring back your account, settings, apps and files from a Homeio backup. What is on the data disk now is replaced by the backup.",
        next: "Restore this backup",
        eta: "About 5 minutes",
      };
    case "restoring":
      return {
        kicker: "Restoring",
        title: "Bringing Homeio back",
        lead: "When it is done, you sign in with the password you had then.",
        next: "",
        eta: "A few minutes",
      };
    case "account":
      return {
        kicker,
        title: "Create your account",
        lead: "It is the only account on this server. From now on you unlock Homeio with your password.",
        next: "Create account",
        eta: "About 3 minutes",
      };
    case "time":
      return {
        kicker,
        title: "Time and storage",
        lead: "Homeio set the clock from your browser. Choose where app data lives.",
        next: "Continue",
        eta: "About 3 minutes",
      };
    case "remote":
      return {
        kicker,
        title: "Reach Homeio from anywhere",
        lead: "Your own address on the internet, with a certificate, set up in a minute.",
        next: "Start free trial",
        eta: "About 2 minutes",
      };
    case "expose":
      return {
        kicker,
        title: "Open your apps from outside",
        lead: "Each app you turn on gets its own address under your homeio.me name. Nothing opens until you say so.",
        next: "Continue",
        eta: "About 1 minute",
      };
    case "twofactor":
      return {
        kicker,
        title: "Protect your account",
        lead: "A code from your phone, on top of your password, when you sign in from a new browser.",
        next: "Turn on",
        eta: "About 2 minutes",
      };
    case "phone":
      return {
        kicker,
        title: "Add your phone",
        lead: "Scan this with the Homeio app. Your phone signs in without a password.",
        next: "I have scanned it",
        eta: "About 1 minute",
      };
    case "apps":
      return {
        kicker,
        title: "Pick your first apps",
        lead: "They install in the background while you finish. Add more from the App Store any time.",
        next: "Continue",
        eta: "Almost done",
      };
    case "backup":
      return {
        kicker,
        title: "Back up Homeio",
        lead: "Settings, your account, apps and their data. Your files, such as photos and videos, aren’t included: keep a copy on another disk.",
        next: "Finish",
        eta: "Last step",
      };
    case "done":
      return { kicker: "All set", title: "Homeio is ready", lead: "", next: "Open my desktop", eta: "Done" };
    case "intro":
      return { kicker: "", title: "", lead: "", next: "", eta: "" };
  }
}

/** What a neighbouring card shows: its icon, title, and what was chosen or what comes. */
export const PEEKS: Record<TrackStep, { icon: HomeioIconName; title: string; upcoming: string }> = {
  welcome: { icon: "homeio-box", title: "Welcome to Homeio", upcoming: "Setup takes about three minutes" },
  restore: { icon: "backup", title: "Restore from a backup", upcoming: "Pick a backup" },
  restoring: { icon: "update", title: "Restoring", upcoming: "Takes a few minutes" },
  signin: { icon: "secret-key", title: "Sign in", upcoming: "With the password from your backup" },
  account: { icon: "users", title: "Your account", upcoming: "One account, unlocked with your password" },
  time: { icon: "clock", title: "Time and storage", upcoming: "Clock and where app data lives" },
  remote: { icon: "language", title: "Remote access", upcoming: "Your own address, free for 30 days" },
  expose: { icon: "app-store", title: "Apps from outside", upcoming: "Pick which apps answer from outside" },
  twofactor: { icon: "secret-key", title: "Two-factor sign-in", upcoming: "A code from your phone when you sign in" },
  phone: { icon: "phone", title: "Your phone", upcoming: "Scan a code with the Homeio app" },
  apps: { icon: "app-store", title: "First apps", upcoming: "Pick a few to install now" },
  backup: { icon: "backup", title: "Backups", upcoming: "Keep a copy of your settings" },
  done: { icon: "homeio-box", title: "Homeio is ready", upcoming: "A summary, then your desktop" },
};

/** The welcome and summary cards say 2.0 after an update. */
export function peekFor(step: TrackStep, upgrade: boolean) {
  if (upgrade && step === "welcome") return { ...PEEKS.welcome, title: "Welcome to Homeio 2.0" };
  if (upgrade && step === "done") return { ...PEEKS.done, title: "Homeio 2.0 is ready" };
  return PEEKS[step];
}

/** What each finished step settled, for the card it leaves behind and the summary. */
export type FirstRunAnswers = {
  username?: string;
  timezone?: string;
  storage?: string;
  remote?: string;
  /** <name>.homeio.me when remote access was set up here; the apps step offers to open apps under it. */
  remoteDomain?: string;
  twoFactor?: boolean;
  phone?: boolean;
  apps?: string[];
  /** Apps opened from outside at the step after remote access, after an update. */
  exposed?: string[];
  backup?: string;
};

export function summaryFor(step: FirstRunStep | TrackStep, answers: FirstRunAnswers): string {
  switch (step) {
    case "welcome":
      return "Setup takes about three minutes";
    case "account":
      return answers.username ? `${answers.username} · password set` : "Password set";
    case "time":
      return [answers.timezone, answers.storage].filter(Boolean).join(" · ") || "Skipped";
    case "remote":
      return answers.remote ?? "Home only";
    case "expose":
      return answers.exposed?.length ? answers.exposed.join(" and ") : "None for now";
    case "twofactor":
      return answers.twoFactor ? "On · backup codes saved" : "Skipped";
    case "phone":
      return answers.phone ? "Pairing code shown" : "Skipped";
    case "apps":
      return answers.apps?.length ? `${answers.apps.join(" and ")} installing` : "None for now";
    case "backup":
      return answers.backup ?? "By hand";
    default:
      return "";
  }
}

export type PasswordCheck = { text: string; ok: boolean; optional?: boolean };

export const MIN_PASSWORD = 12;

export function passwordChecks(password: string, again: string): PasswordCheck[] {
  return [
    { text: `${MIN_PASSWORD} characters or more`, ok: password.length >= MIN_PASSWORD },
    { text: "Both passwords match", ok: password.length > 0 && password === again },
    { text: "A number or symbol (optional)", ok: /[^A-Za-z]/.test(password), optional: true },
  ];
}

/** The server's rule for a username: 3 to 32 lowercase letters, digits, - or _. */
export function normalizeUsername(value: string) {
  return value.trim().toLowerCase();
}

export function isValidUsername(value: string) {
  return /^[a-z0-9_-]{3,32}$/.test(normalizeUsername(value));
}

/** One picked app on the "Installing your apps" view (board CSetup_installing). */
export type StarterInstall = {
  state: "waiting" | "running" | "done" | "failed";
  status: string;
  percent: number;
};

/**
 * What a store operation means on that view. The server runs a few at a time
 * and keeps the rest "queued", which reads as waiting its turn.
 */
export function starterInstall(operation: { status: string; currentStep: string; progressPercent: number } | null): StarterInstall {
  if (!operation || operation.status === "queued") return { state: "waiting", status: "Waiting its turn", percent: 0 };
  if (operation.status === "success") return { state: "done", status: "Installed · on the taskbar", percent: 100 };
  if (operation.status === "error") return { state: "failed", status: "Couldn’t install · retry from the App Store", percent: 100 };
  const percent = Math.max(2, Math.min(99, Math.round(operation.progressPercent)));
  if (operation.currentStep === "pull-images") {
    // Pulling runs from 15% to 80% of the whole operation (see installSteps).
    const pulled = Math.min(100, Math.max(0, Math.round(((operation.progressPercent - 15) / 65) * 100)));
    return { state: "running", status: `Downloading · ${pulled}%`, percent };
  }
  if (operation.currentStep === "compose-up" || operation.currentStep === "health-check") return { state: "running", status: "Starting up", percent };
  return { state: "running", status: "Preparing", percent };
}

/** The homeio.me views inside step 3 (boards CSetup_remote*). */
export type RemoteView = "pick" | "email" | "code" | "name" | "connecting" | "on" | "error";

export function remoteCopy(
  view: RemoteView,
  ctx: { email: string; domain: string },
  numbered: TrackStep[] = NUMBERED,
): { kicker: string; title: string; lead: string } | null {
  const kicker = `Step ${numbered.indexOf("remote") + 1} of ${numbered.length} · homeio.me`;
  switch (view) {
    case "pick":
      return null;
    case "email":
      return { kicker, title: "Create your homeio.me account", lead: "It holds your address and your trial. You sign in with a code sent by email, no password." };
    case "code":
      return { kicker, title: "Check your email", lead: `Type the 6-digit code we sent to ${ctx.email}.` };
    case "name":
      return { kicker, title: "Choose your address", lead: "Homeio opens at this name from anywhere. Apps you open from outside get their own address under it." };
    case "connecting":
      return { kicker, title: `Connecting ${ctx.domain}`, lead: "Homeio checks from outside that your address answers before going on." };
    case "on":
      return { kicker, title: `${ctx.domain} is ready`, lead: "Homeio now opens from anywhere at this address, always behind your sign-in." };
    case "error":
      return { kicker, title: `${ctx.domain} does not answer yet`, lead: "Your account and name are saved. The last check failed." };
  }
}

/** The address an app gets under <name>.homeio.me, as the server builds it (toSubdomain). */
export function remoteAppHost(appId: string, domain: string) {
  const label = appId.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-/, "").replace(/-$/, "").slice(0, 63);
  return `${label}.${domain}`;
}

export const INSTALLING_COPY = {
  title: "Installing your apps",
  lead: "They keep going in the background, so you can finish setup now. Each app shows up in the launcher when it is ready.",
};
