"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Check, Home } from "@/components/icons/platform-icons";
import { HOMEIO_WALLPAPER, resolveWallpaperSrc } from "@/lib/desktop/appearance";
import type { OnboardingState } from "@/lib/shared/contracts/onboarding";
import { cn } from "@/lib/utils";
import { AccountStep, WelcomeArt, WelcomeStep } from "@/modules/onboarding/components/first-run/account-steps";
import { RestoreStep, RestoringStep, type StartedRestore } from "@/modules/onboarding/components/first-run/restore-steps";
import { AppsStep, BackupStep, DoneArt, DoneStep, doneLead } from "@/modules/onboarding/components/first-run/finish-steps";
import {
  INSTALLING_COPY,
  type RemoteView,
  remoteCopy,
  NUMBERED,
  copyFor,
  peekFor,
  upgradeSteps,
  nextStep,
  previousStep,
  serverStepFor,
  stepForServer,
  summaryFor,
  type FirstRunAnswers,
  type FirstRunStep,
  type TrackStep,
} from "@/modules/onboarding/components/first-run/first-run-model";
import { PhoneStep, TwoFactorStep } from "@/modules/onboarding/components/first-run/qr-steps";
import { RemoteStep } from "@/modules/onboarding/components/first-run/remote-step";
import { TimeStep } from "@/modules/onboarding/components/first-run/time-step";
import { ExposeStep, UpgradeDoneStep, UpgradeWelcomeStep } from "@/modules/onboarding/components/first-run/upgrade-steps";
import { StepError, sendJson } from "@/modules/onboarding/components/first-run/wizard-parts";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { fetchSystemBackupsRequest } from "@/modules/settings/hooks/backend/api";
import localFont from "next/font/local";
import { useCallback, useEffect, useState } from "react";

const handwriting = localFont({ src: "../../../../app/fonts/dancing-script-latin-700-normal.woff2", weight: "700", display: "swap" });

const GLASS =
  "border border-[var(--wizard-edge)] bg-[var(--wizard-glass)] backdrop-blur-[40px] backdrop-saturate-[180%] shadow-[0_40px_100px_rgba(40,24,8,0.3)] dark:shadow-[0_40px_100px_rgba(0,0,0,0.55)]";
const PILL = cn("flex h-11 items-center rounded-full border border-[var(--wizard-edge)] bg-[var(--wizard-glass)] backdrop-blur-[24px] backdrop-saturate-[180%]");

export type FirstRunProps = {
  /** Shown in "Set up …"; the server's name before anyone has signed in. */
  hostname: string;
  version: string;
  wallpaper: string;
  /** What Homeio sends without being asked, said on the account step. */
  telemetryNote: string;
  /** A signed-in server part-way through setup resumes; a new one starts at the intro. */
  resume?: OnboardingState;
  /** Injected in tests instead of a real navigation. */
  onFinished?: () => void;
};

/** The handwritten Welcome: the word is drawn, then filled; any key or click goes on. */
function Intro({ onContinue }: { onContinue: () => void }) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      onContinue();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onContinue]);

  return (
    <button
      type="button"
      aria-label="Welcome to Homeio. Press any key or click to begin"
      onClick={onContinue}
      className="absolute inset-0 flex cursor-default flex-col items-center justify-center gap-1.5 bg-[var(--wizard-veil)] text-white backdrop-blur-[18px] backdrop-saturate-[140%]"
    >
      <svg
        viewBox="0 0 1200 300"
        role="img"
        aria-label="Welcome"
        className={cn("w-[min(1200px,94vw)] overflow-visible drop-shadow-[0_6px_30px_rgba(0,0,0,0.25)]", "animate-[homeio-hand-reveal_2.6s_0.3s_cubic-bezier(0.4,0,0.2,1)_both]")}
      >
        <text
          x="600"
          y="215"
          textAnchor="middle"
          className={cn(handwriting.className, "animate-[homeio-hand-draw_2.8s_0.3s_cubic-bezier(0.4,0,0.2,1)_forwards,homeio-hand-fill_0.9s_2.6s_ease_forwards]")}
          style={{ fontSize: 230, fill: "#FFFFFF", fillOpacity: 0, stroke: "#FFFFFF", strokeWidth: 3, strokeLinejoin: "round", strokeDasharray: 1600, strokeDashoffset: 1600 }}
        >
          Welcome
        </text>
      </svg>
      <span className={cn("text-[44px] font-extrabold tracking-[-0.03em] [text-shadow:0_4px_24px_rgba(0,0,0,0.25)]", "animate-[homeio-wiz-rise_700ms_3s_cubic-bezier(0.2,0.8,0.2,1)_both]")}>to Homeio</span>
      <span className={cn("mt-2.5 text-lg font-semibold opacity-85", "animate-[homeio-wiz-rise_700ms_3.4s_cubic-bezier(0.2,0.8,0.2,1)_both]")}>
        Bienvenue · <bdi>مرحبا</bdi> · Welcome
      </span>
      <span
        className={cn(
          "absolute inset-x-0 bottom-14 text-center text-[15px] font-bold [text-shadow:0_1px_10px_rgba(0,0,0,0.35)]",
          "animate-[homeio-wiz-rise_600ms_4s_both,homeio-intro-hint_2.4s_4.6s_ease-in-out_infinite]",
        )}
      >
        Press any key or click to begin
      </span>
    </button>
  );
}

/** A neighbour on the track: what was done, or what comes next. */
function Peek({ step, side, answers, upgrade }: { step: TrackStep; side: "prev" | "next"; answers: FirstRunAnswers; upgrade: boolean }) {
  const peek = peekFor(step, upgrade);
  const summary = side === "prev" ? summaryFor(step, answers) : peek.upcoming;
  const skipped = summary === "Skipped";
  return (
    <div
      aria-hidden
      className={cn(
        GLASS,
        "absolute top-0 hidden h-full w-[760px] flex-col justify-center gap-3.5 rounded-[40px] px-[52px] py-12 opacity-45 [scale:0.9] min-[1180px]:flex",
        side === "prev" ? "left-[calc(50%_-_1180px)] items-end text-right" : "left-[calc(50%_+_420px)] items-start",
      )}
    >
      <HomeioIcon name={peek.icon} size={72} />
      {side === "prev" && skipped ? (
        <span className="flex h-7 items-center rounded-full bg-surface-2 px-3 text-[13px] font-extrabold text-fg-2">Skipped</span>
      ) : side === "prev" ? (
        <span className="flex h-7 items-center gap-1.5 rounded-full bg-ok-soft px-3 text-[13px] font-extrabold text-ok-ink">
          <Check className="size-3" strokeWidth={3.6} />
          {step === "welcome" ? "Read" : "Done"}
        </span>
      ) : (
        <span className="flex h-7 items-center rounded-full bg-info-soft px-3 text-[13px] font-extrabold text-info-ink">Next</span>
      )}
      <span className="max-w-[230px] text-[26px] leading-[1.1] font-extrabold tracking-[-0.02em]">{peek.title}</span>
      <span className="max-w-[230px] text-[15px] font-semibold text-fg-2">{skipped ? "You can do this later in Settings" : summary}</span>
    </div>
  );
}

export function FirstRun({ hostname, version, wallpaper, telemetryNote, resume, onFinished }: FirstRunProps) {
  // A 1.x install after updating: only what 1.x never had (boards CUpg_*).
  const upgrade = resume?.status === "upgrade";
  const [step, setStep] = useState<FirstRunStep>(upgrade ? "welcome" : resume ? stepForServer(resume.step) : "intro");
  const [direction, setDirection] = useState<"forward" | "backward">("forward");
  const [answers, setAnswers] = useState<FirstRunAnswers>(() => ({
    ...(resume?.timezone ? { timezone: resume.timezone } : {}),
    ...(resume?.defaultStorageRoot ? { storage: resume.defaultStorageRoot } : {}),
  }));
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<StartedRestore | null>(null);
  const [installing, setInstalling] = useState(false);
  const [remoteView, setRemoteView] = useState<{ view: RemoteView; email: string; domain: string }>({ view: "pick", email: "", domain: "" });
  const onRemoteView = useCallback((view: RemoteView, ctx: { email: string; domain: string }) => setRemoteView({ view, ...ctx }), []);

  // What is already set decides which upgrade steps show. Read once at the
  // start: turning two-factor on halfway must not make its step vanish.
  const { data: user, isError: userUnknown } = useCurrentUser();
  const [setAtStart, setSetAtStart] = useState<{ twoFactorOn: boolean; backupScheduled: boolean } | null>(null);
  useEffect(() => {
    if (!upgrade || setAtStart || (!user && !userUnknown)) return;
    // Unknown means asked: offering a step that is already done beats hiding one.
    const twoFactorOn = Boolean(user?.twoFactor?.enabled);
    fetchSystemBackupsRequest()
      .then((list) => setSetAtStart({ twoFactorOn, backupScheduled: list.settings.enabled }))
      .catch(() => setSetAtStart({ twoFactorOn, backupScheduled: false }));
  }, [upgrade, user, userUnknown, setAtStart]);
  const stepsFor = useCallback(
    (current: FirstRunAnswers) =>
      upgrade
        ? upgradeSteps({ remoteDomain: current.remoteDomain, twoFactorOn: setAtStart?.twoFactorOn ?? false, backupScheduled: setAtStart?.backupScheduled ?? false })
        : NUMBERED,
    [upgrade, setAtStart],
  );

  const move = useCallback((to: FirstRunStep, way: "forward" | "backward") => {
    setDirection(way);
    setStep(to);
    setError(null);
  }, []);

  /** Records where setup is on the server, so a reload comes back to it. */
  const record = useCallback(
    async (to: FirstRunStep, saved?: Record<string, string | null>) => {
      // The upgrade flow is short and starts over from its welcome card.
      if (upgrade) return;
      const number = serverStepFor(to);
      if (number === null) return;
      await sendJson("/api/v1/setup/step", "POST", { step: number, ...saved }, "Setup couldn’t save this step.");
    },
    [upgrade],
  );

  const advance = useCallback(
    async (patch: FirstRunAnswers | null, saved?: Record<string, string | null>) => {
      // A started trial adds the apps step: decide with this step's answer.
      const to = nextStep(step, stepsFor({ ...answers, ...patch }));
      if (!to || to === "signin") return;
      try {
        if (to === "done") await sendJson("/api/v1/setup/complete", "POST", {}, "Setup couldn’t finish.");
        else await record(to, saved);
        if (patch) setAnswers((current) => ({ ...current, ...patch }));
        move(to, "forward");
      } catch (reason) {
        // Staying put: moving on past a step the server didn't record would
        // lose the answer on a reload.
        setError(reason instanceof Error ? reason.message : "Setup couldn’t save this step.");
      }
    },
    [move, record, step, stepsFor, answers],
  );

  const back = useCallback(() => {
    const to = previousStep(step, stepsFor(answers));
    // The account exists once made: going back stops at the first step after it.
    // After an update, the welcome card is the start of the flow and can be gone back to.
    if (!to || to === "account" || (to === "welcome" && !upgrade) || to === "signin") return;
    void record(to).catch(() => undefined);
    move(to, "backward");
  }, [move, record, step, stepsFor, answers, upgrade]);

  const open = useCallback(() => {
    // A full load: the desktop opens its live streams from a clean start.
    if (onFinished) onFinished();
    else window.location.assign("/");
  }, [onFinished]);

  /** "Later, in Settings": the flow is done for good, each step stays in Settings. */
  const later = useCallback(async () => {
    try {
      await sendJson("/api/v1/setup/complete", "POST", {}, "Setup couldn’t finish.");
      open();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Setup couldn’t finish.");
    }
  }, [open]);

  const numbered = stepsFor(answers);
  const baseCopy = copyFor(step, version, numbered, upgrade);
  const remoteOverride = step === "remote" ? remoteCopy(remoteView.view, remoteView, numbered) : null;
  const copy = step === "apps" && installing ? { ...baseCopy, ...INSTALLING_COPY } : remoteOverride ? { ...baseCopy, ...remoteOverride } : baseCopy;
  const n = step === "intro" ? -1 : numbered.indexOf(step);
  const prev = previousStep(step, numbered);
  const next = nextStep(step, numbered);

  let art = null;
  if (step === "welcome") art = <WelcomeArt />;
  if (step === "done") art = <DoneArt />;

  let body = null;
  if (step === "welcome" && upgrade)
    body = setAtStart ? <UpgradeWelcomeStep next={copy.next} onNext={() => void advance(null)} onLater={later} /> : null;
  else if (step === "welcome")
    body = <WelcomeStep next={copy.next} onNext={() => move("account", "forward")} onRestore={() => move("restore", "forward")} />;
  if (step === "restore")
    body = (
      <RestoreStep
        next={copy.next}
        onBack={() => move("welcome", "backward")}
        onStarted={(restore) => {
          setStarted(restore);
          move("restoring", "forward");
        }}
      />
    );
  if (step === "restoring" && started) body = <RestoringStep started={started} onBack={() => move("restore", "backward")} />;
  if (step === "account")
    body = (
      <AccountStep
        next={copy.next}
        telemetryNote={telemetryNote}
        onCreated={(patch) => {
          setAnswers((current) => ({ ...current, ...patch }));
          void advance(patch);
        }}
      />
    );
  if (step === "time")
    body = <TimeStep next={copy.next} onDone={(patch, saved) => advance(patch, saved)} />;
  if (step === "remote") body = <RemoteStep onBack={back} onDone={(patch) => advance(patch)} onView={onRemoteView} />;
  if (step === "expose") body = <ExposeStep onBack={back} onDone={(patch) => advance(patch)} />;
  if (step === "twofactor") body = <TwoFactorStep onBack={back} onDone={(patch) => advance(patch)} />;
  if (step === "phone") body = <PhoneStep onBack={back} onDone={(patch) => advance(patch)} />;
  if (step === "apps") body = <AppsStep onBack={back} onDone={(patch) => advance(patch)} onInstalling={setInstalling} remoteDomain={answers.remoteDomain} />;
  if (step === "backup") body = <BackupStep onBack={back} onDone={(patch) => advance(patch)} />;
  if (step === "done") body = upgrade ? <UpgradeDoneStep answers={answers} onOpen={open} /> : <DoneStep answers={answers} onOpen={open} />;

  return (
    <main className="relative h-dvh min-h-[560px] overflow-clip bg-bg font-sans text-fg tabular-nums" data-testid="first-run">
      {/* Homeio's own wallpaper has a dark version, picked by the theme. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={wallpaper} alt="" className={cn("absolute inset-0 size-full object-cover", wallpaper === HOMEIO_WALLPAPER && "dark:hidden")} />
      {wallpaper === HOMEIO_WALLPAPER ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={resolveWallpaperSrc(wallpaper, "dark")} alt="" className="absolute inset-0 hidden size-full object-cover dark:block" />
      ) : null}
      <div aria-hidden className="absolute inset-0 bg-[var(--wizard-veil)]" />

      {step === "intro" ? (
        <Intro onContinue={() => move("welcome", "forward")} />
      ) : (
        <>
          <header className="absolute inset-x-4 top-4 flex items-center gap-2.5 sm:inset-x-8 sm:top-7">
            <span className={cn(PILL, "gap-2.5 pr-4 pl-1.5 text-[15px] font-extrabold")}>
              <span className="flex size-8 items-center justify-center rounded-[10px] bg-[#1A66E0] text-white">
                <Home className="size-[17px]" strokeWidth={2.4} />
              </span>
              <span className="max-w-[40vw] truncate">{upgrade ? "Homeio 2.0" : `Set up ${hostname}`}</span>
            </span>
            <span className="flex-1" />
            <span className={cn(PILL, "hidden px-4 text-sm font-bold text-fg-2 sm:flex")}>{copy.eta}</span>
            <span className={cn(PILL, "gap-2 pr-4 pl-2.5 text-sm font-bold")} aria-label="Language: English">
              <HomeioIcon name="language" size={24} />
              English
            </span>
          </header>

          <div
            key={step}
            className={cn(
              "absolute inset-x-0 top-[84px] bottom-[96px] sm:top-[112px]",
              step !== "welcome" &&
                (direction === "forward"
                  ? "animate-[homeio-wiz-forward_720ms_cubic-bezier(0.2,0.8,0.2,1)_both]"
                  : "animate-[homeio-wiz-backward_720ms_cubic-bezier(0.2,0.8,0.2,1)_both]"),
            )}
          >
            {prev ? <Peek step={prev} side="prev" answers={answers} upgrade={upgrade} /> : null}
            <section
              aria-label={copy.title}
              className={cn(
                GLASS,
                "absolute top-0 left-[calc(50%_-_min(380px,_50vw_-_16px))] flex max-h-full w-[min(760px,_calc(100vw_-_32px))] flex-col gap-5 overflow-y-auto rounded-[40px] px-6 py-8 sm:min-h-[min(660px,_100%)] sm:justify-center sm:px-12 sm:pt-10 sm:pb-9",
                step === "welcome" ? "animate-[homeio-wiz-rise_520ms_cubic-bezier(0.2,0.8,0.2,1)_both]" : "animate-[homeio-wiz-focus_720ms_cubic-bezier(0.2,0.8,0.2,1)_both]",
              )}
            >
              {art}
              <div className={"flex flex-col gap-2 animate-[homeio-wiz-rise_480ms_260ms_cubic-bezier(0.2,0.8,0.2,1)_both]"}>
                <span className="text-sm font-extrabold text-info-ink">{copy.kicker}</span>
                <h1 className="text-[32px] leading-[1.1] font-extrabold tracking-[-0.02em]">{copy.title}</h1>
                {copy.lead || step === "done" ? (
                  <p className="max-w-[600px] text-base leading-normal font-medium text-fg-2">{step === "done" ? (upgrade ? "Everything else is where you left it. Change any of this later in Settings." : doneLead(answers)) : copy.lead}</p>
                ) : null}
              </div>
              {body}
              {error ? <StepError>{error}</StepError> : null}
            </section>
            {next && step !== "welcome" ? <Peek step={next} side="next" answers={answers} upgrade={upgrade} /> : null}
          </div>

          {n >= 0 ? (
            <div className="absolute inset-x-0 bottom-6 flex flex-col items-center gap-3 sm:bottom-10">
              <ol aria-label="Setup progress" className="flex items-center gap-2">
                {numbered.map((id, index) => (
                  <li
                    key={id}
                    aria-current={index === n ? "step" : undefined}
                    aria-label={peekFor(id, upgrade).title}
                    className={cn(
                      "h-2 rounded-full",
                      index === n ? "w-[30px] bg-white animate-[homeio-wiz-dot_500ms_300ms_cubic-bezier(0.2,0.8,0.2,1)_both]" : "w-2",
                      index < n ? "bg-white" : index > n ? "bg-white/55 dark:bg-white/35" : "",
                    )}
                  />
                ))}
              </ol>
              <span className="text-sm font-bold text-white [text-shadow:0_1px_8px_rgba(0,0,0,0.45)]">
                Step {n + 1} of {numbered.length} · {peekFor(numbered[n], upgrade).title}
              </span>
            </div>
          ) : null}
        </>
      )}
      <span className="sr-only" aria-live="polite">
        {copy.title}
      </span>
    </main>
  );
}
