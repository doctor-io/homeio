"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { Check, Eye, EyeOff } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import {
  isValidUsername,
  normalizeUsername,
  passwordChecks,
  type FirstRunAnswers,
} from "@/modules/onboarding/components/first-run/first-run-model";
import {
  RISE_120,
  RISE_340,
  StepError,
  StepFooter,
  WIZARD_FIELD,
  WizardField,
  errorMessage,
  sendJson,
} from "@/modules/onboarding/components/first-run/wizard-parts";
import { useState } from "react";

const PERKS: { title: string; sub: string; icon: HomeioIconName }[] = [
  { title: "Apps in one click", sub: "A whole store of apps, updated and healed for you", icon: "apps" },
  { title: "Your files, everywhere", sub: "From the desktop, your phone or a NAS", icon: "folder-pictures" },
  { title: "Private by default", sub: "Nothing leaves your network unless you say so", icon: "secret-key" },
];

export function WelcomeStep({ next, onNext, onRestore }: { next: string; onNext: () => void; onRestore: () => void }) {
  return (
    <>
      <ul className={cn("flex flex-col gap-3.5", RISE_340)}>
        {PERKS.map((perk) => (
          <li key={perk.title} className="flex items-center gap-3.5">
            <HomeioIcon name={perk.icon} size={46} />
            <span className="flex flex-col">
              <span className="text-base font-extrabold">{perk.title}</span>
              <span className="text-sm font-medium text-fg-2">{perk.sub}</span>
            </span>
          </li>
        ))}
      </ul>
      <StepFooter
        next={next}
        onNext={onNext}
        leading={
          <button
            type="button"
            onClick={onRestore}
            className="flex h-[52px] items-center gap-2 rounded-full bg-window-control pr-5 pl-4 text-[15px] font-bold hover:bg-hover"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M4 12a8 8 0 1 0 2.3-5.7M4 4v5h5" />
            </svg>
            Restore from a backup
          </button>
        }
      />
    </>
  );
}

/** The welcome card's own picture, above the text. */
export function WelcomeArt() {
  return <HomeioIcon name="homeio-box" size={104} className={cn("animate-homeio-float", RISE_120)} />;
}

export function AccountStep({
  next,
  onCreated,
  telemetryNote,
}: {
  next: string;
  onCreated: (answers: FirstRunAnswers) => void;
  /** What Homeio sends without being asked, said before the account exists. */
  telemetryNote: string;
}) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const checks = passwordChecks(password, again);
  const nameOk = isValidUsername(name);
  const ready = nameOk && checks.every((check) => check.ok || check.optional);
  const username = normalizeUsername(name);

  async function create() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      // Signs in as well: the session cookie comes back with the account.
      await sendJson("/api/auth/register", "POST", { username, password, confirmPassword: again }, "The account couldn’t be created.");
      onCreated({ username });
    } catch (reason) {
      setError(errorMessage(reason, "The account couldn’t be created."));
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <div className={cn("flex flex-col gap-4", RISE_340)}>
        <div className="flex items-center gap-4">
          <span className="flex size-16 shrink-0 items-center justify-center rounded-full bg-accent-fill text-[28px] font-extrabold text-white shadow-[0_0_0_4px_var(--info-soft)]">
            {username.charAt(0).toUpperCase() || "?"}
          </span>
          <WizardField
            label="Your name, shown on the lock screen"
            // Also say why Continue stays grey once the password is filled and the name is not.
            hint={name && !nameOk ? "3 to 32 lowercase letters, digits, - or _." : !name && password ? "Choose a name to continue." : undefined}
          >
            <input
              autoFocus
              autoComplete="username"
              className={WIZARD_FIELD}
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={Boolean(name) && !nameOk}
            />
          </WizardField>
        </div>
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <WizardField label="Password">
            <span className="flex h-[52px] items-center gap-2 rounded-2xl border border-line-strong bg-surface pr-1.5 pl-[18px] focus-within:border-2 focus-within:border-accent-fill">
              <input
                type={show ? "text" : "password"}
                autoComplete="new-password"
                className="min-w-0 flex-1 bg-transparent text-base font-semibold outline-none"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button
                type="button"
                aria-label={show ? "Hide the password" : "Show the password"}
                onClick={() => setShow((value) => !value)}
                className="flex size-[38px] items-center justify-center rounded-xl text-fg-2 hover:bg-hover"
              >
                {show ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}
              </button>
            </span>
          </WizardField>
          <WizardField label="Type it again">
            <input
              type={show ? "text" : "password"}
              autoComplete="new-password"
              placeholder="Same password"
              className={WIZARD_FIELD}
              value={again}
              onChange={(event) => setAgain(event.target.value)}
            />
          </WizardField>
        </div>
        <ul aria-label="Password checks" className="grid grid-cols-1 gap-x-3.5 gap-y-2 sm:grid-cols-2">
          {checks.map((check) => (
            <li key={check.text} className={cn("flex items-center gap-2 text-[13.5px] font-bold", check.ok ? "text-ok-ink" : "text-fg-3")}>
              <span
                aria-hidden
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-full",
                  check.ok ? "bg-ok text-white" : "border-2 border-line-strong",
                )}
              >
                {check.ok ? <Check className="size-[11px]" strokeWidth={4} /> : null}
              </span>
              {check.text}
            </li>
          ))}
        </ul>
        {error ? <StepError>{error}</StepError> : null}
      </div>
      <StepFooter next={next} onNext={() => void create()} nextDisabled={!ready} busy={busy} />
      <p className="-mt-1 text-center text-[13px] font-semibold text-fg-2">{telemetryNote}</p>
    </form>
  );
}
