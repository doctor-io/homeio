"use client";

import { copyAndTell } from "@/lib/client/copy-text";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Check } from "@/components/icons/platform-icons";
import { REMOTE_ACCESS_PRICE_FALLBACK, type RemoteAccessAccount, type RemoteAccessNameCheck, type RemoteAccessStatus } from "@/lib/shared/contracts/remote-access";
import { cn } from "@/lib/utils";
import type { FirstRunAnswers, RemoteView } from "@/modules/onboarding/components/first-run/first-run-model";
import { RISE_340, StepError, StepFooter, WIZARD_FIELD, WizardField, errorMessage, sendJson } from "@/modules/onboarding/components/first-run/wizard-parts";
import { useEffect, useRef, useState } from "react";

/**
 * Step 3: Remote access on <name>.homeio.me, free for 30 days (boards
 * CSetup_remote*). Tailscale and Cloudflare live in Settings › Network.
 * Once the name is reserved the step waits until the address answers from
 * outside or fails; a failure offers Try again or Set up later.
 */

const API = "/api/v1/settings/remote-access";
const POLL_MS = 3000;
const WAIT_MS = 120_000;
const RESEND_S = 60;
const NAME = /^[a-z0-9][a-z0-9-]{1,18}[a-z0-9]$/;

type Progress = "reserving" | "certificate" | "on" | "failed";

async function readData<T>(url: string): Promise<T | null> {
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return null;
    return ((await response.json()) as { data: T }).data;
  } catch {
    return null;
  }
}

const dateOf = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

function CheckDot() {
  return (
    <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-accent-fill text-white">
      <Check className="size-[11px]" strokeWidth={4} />
    </span>
  );
}

export function RemoteStep({
  onBack,
  onDone,
  onView,
}: {
  onBack: () => void;
  onDone: (answers: FirstRunAnswers | null) => Promise<void>;
  onView: (view: RemoteView, ctx: { email: string; domain: string }) => void;
}) {
  const [view, setView] = useState<RemoteView>("pick");
  const [account, setAccount] = useState<RemoteAccessAccount | null>(null);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [resendIn, setResendIn] = useState(0);
  const [name, setName] = useState("");
  const [check, setCheck] = useState<RemoteAccessNameCheck | null>(null);
  const [progress, setProgress] = useState<Progress>("reserving");
  const [domain, setDomain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [price, setPrice] = useState(REMOTE_ACCESS_PRICE_FALLBACK);
  const codeRef = useRef<HTMLInputElement>(null);

  const shownDomain = domain || `${name || "your-name"}.homeio.me`;
  useEffect(() => onView(view, { email: email || account?.email || "", domain: shownDomain }), [view, email, account, shownDomain, onView]);

  // Signed in before (a reload, or a second try): skip the account screens.
  useEffect(() => {
    void Promise.all([readData<RemoteAccessAccount>(`${API}/account`), readData<RemoteAccessStatus>(API)]).then(([acc, status]) => {
      setAccount(acc);
      if (acc) setEmail(acc.email);
      if (status?.price) setPrice(status.price);
      if (status?.enabled && status.domain) {
        setDomain(status.domain);
        setName(status.name ?? "");
        setProgress(status.connected ? "on" : "certificate");
        setView(status.connected ? "on" : "connecting");
      }
    });
  }, []);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendIn]);

  // Pre-fills the first free name built from the username (user, user-home, user2…); never over what they typed.
  useEffect(() => {
    if (view !== "name") return;
    void readData<{ suggestion: string | null }>(`${API}/name`).then((result) => {
      if (result?.suggestion) setName((typed) => typed || result.suggestion!);
    });
  }, [view]);

  // Availability, checked a moment after typing stops.
  useEffect(() => {
    setCheck(null);
    if (view !== "name" || !NAME.test(name) || name.includes("--")) return;
    const timer = setTimeout(() => {
      void readData<RemoteAccessNameCheck>(`${API}/name?name=${encodeURIComponent(name)}`).then((result) => setCheck(result));
    }, 400);
    return () => clearTimeout(timer);
  }, [name, view]);

  // Waiting: poll until the address answers from outside, or give up.
  useEffect(() => {
    if (view !== "connecting" || progress !== "certificate") return;
    const started = Date.now();
    const timer = setInterval(() => {
      void readData<RemoteAccessStatus>(API).then((status) => {
        if (status?.connected) {
          setProgress("on");
          setView("on");
        } else if (Date.now() - started > WAIT_MS) {
          setProgress("failed");
          setError(status?.error ?? "The address does not answer from outside.");
          setView("error");
        }
      });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [view, progress]);

  function go(to: RemoteView) {
    setError(null);
    setView(to);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError(errorMessage(reason, "That didn’t work."));
    } finally {
      setBusy(false);
    }
  }

  const sendCode = () =>
    run(async () => {
      await sendJson(`${API}/account`, "POST", { email: email.trim() }, "The code could not be sent.");
      setCode("");
      setResendIn(RESEND_S);
      go("code");
    });

  async function reserve() {
    setProgress("reserving");
    go("connecting");
    try {
      const status = await sendJson<RemoteAccessStatus>(API, "POST", { name }, "That name could not be reserved.");
      setDomain(status.domain ?? `${name}.homeio.me`);
      setProgress(status.connected ? "on" : "certificate");
      if (status.connected) setView("on");
    } catch (reason) {
      setProgress("failed");
      setError(errorMessage(reason, "That name could not be reserved."));
      setView("error");
    }
  }

  async function retry() {
    if (progress === "failed" && !domain) return go("name");
    const status = await readData<RemoteAccessStatus>(API);
    if (!status?.enabled) return go("name");
    setError(null);
    setProgress("certificate");
    setView("connecting");
    await sendJson(API, "PUT", {}, "The tunnel could not restart.").catch(() => undefined);
  }

  const later = () => void onDone({ remote: "Set up later" });

  if (view === "pick") {
    const perks = ["Open Homeio from any browser, always behind your sign-in", "Pick which apps open from outside, one by one", "No port to open on your router"];
    return (
      <>
        <div className={cn("flex flex-col gap-3", RISE_340)}>
          <div className="flex flex-col gap-4 rounded-3xl border-2 border-accent-fill bg-surface px-6 py-[22px] shadow-[var(--shadow-hairline)]">
            <div className="flex items-center gap-4">
              <HomeioIcon name="language" size={56} />
              <span className="flex min-w-0 flex-col gap-1">
                <span className="flex flex-wrap items-center gap-2.5">
                  <span className="text-lg font-extrabold">Remote access · homeio.me</span>
                  <span className="flex h-6 items-center rounded-full bg-ok-soft px-2.5 text-xs font-extrabold text-ok-ink">Free for 30 days</span>
                </span>
                <span className="font-mono text-sm text-fg-2">{account ? `Signed in as ${account.email}` : "yourname.homeio.me"}</span>
              </span>
            </div>
            <ul className="flex flex-col gap-2.5">
              {perks.map((perk) => (
                <li key={perk} className="flex items-center gap-2.5 text-sm font-bold">
                  <CheckDot />
                  {perk}
                </li>
              ))}
            </ul>
          </div>
          <p className="text-[13px] leading-snug font-semibold text-fg-2">
            After the trial, {price}. No card until then. Homeio itself stays free and open source. Tailscale and Cloudflare are in Settings › Network.
          </p>
        </div>
        <StepFooter
          next={account && account.status !== "expired" ? "Choose your address" : "Start free trial"}
          onNext={() => go(account && account.status !== "expired" ? "name" : "email")}
          onBack={onBack}
          onSkip={() => void onDone({ remote: "Home only" })}
          skipLabel="Not now, home only"
        />
      </>
    );
  }

  if (view === "email") {
    const perks = ["Your address, like yourname.homeio.me", "Your 30-day trial, then your plan", "Sign in with a code, no password to keep"];
    return (
      <>
        <div className={cn("flex flex-col gap-3.5", RISE_340)}>
          <WizardField label="Email">
            <input type="email" autoComplete="email" autoFocus className={WIZARD_FIELD} value={email} onChange={(event) => setEmail(event.target.value)} />
          </WizardField>
          <ul className="flex flex-col gap-2.5 rounded-[18px] bg-hover px-4 py-3.5">
            {perks.map((perk) => (
              <li key={perk} className="flex items-center gap-2.5 text-sm font-bold">
                <CheckDot />
                {perk}
              </li>
            ))}
          </ul>
          <p className="text-[13px] font-semibold text-fg-2">
            By continuing you accept the homeio.me{" "}
            <a href="https://homeio.me/terms" target="_blank" rel="noreferrer" className="text-link hover:underline">terms</a> and{" "}
            <a href="https://homeio.me/privacy" target="_blank" rel="noreferrer" className="text-link hover:underline">privacy policy</a>.
          </p>
          {error ? <StepError>{error}</StepError> : null}
        </div>
        <StepFooter next="Email me a code" onNext={() => void sendCode()} nextDisabled={!/^\S+@\S+\.\S+$/.test(email.trim())} busy={busy} onBack={() => go("pick")} />
      </>
    );
  }

  if (view === "code") {
    const digits = Array.from({ length: 6 }, (_, i) => code[i] ?? "");
    return (
      <>
        <div className={cn("flex flex-col gap-4", RISE_340)}>
          <label className="relative flex w-fit gap-2.5" aria-label="6-digit code">
            {digits.map((digit, i) => (
              <span
                key={i}
                aria-hidden
                className={cn(
                  "flex h-16 w-14 items-center justify-center rounded-2xl bg-surface text-[28px] font-extrabold",
                  i === Math.min(code.length, 5) ? "border-2 border-accent-fill" : "border border-line-strong",
                )}
              >
                {digit}
              </span>
            ))}
            <input
              ref={codeRef}
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              className="absolute inset-0 opacity-0"
            />
          </label>
          <p className="flex flex-wrap items-center gap-1.5 text-[13.5px] font-bold text-fg-2">
            No email? Check spam, or{" "}
            {resendIn > 0 ? (
              <span>resend in 0:{String(resendIn).padStart(2, "0")}</span>
            ) : (
              <button type="button" className="text-link hover:underline" onClick={() => void sendCode()}>resend it</button>
            )}
            <span aria-hidden>·</span>
            <button type="button" className="text-link hover:underline" onClick={() => go("email")}>Use another email</button>
          </p>
          {error ? <StepError>{error}</StepError> : null}
        </div>
        <StepFooter
          next="Verify"
          nextDisabled={code.length !== 6}
          busy={busy}
          onBack={() => go("email")}
          onNext={() =>
            void run(async () => {
              const acc = await sendJson<RemoteAccessAccount>(`${API}/account`, "PUT", { email: email.trim(), code }, "Wrong or expired code.");
              setAccount(acc);
              go("name");
            })
          }
        />
      </>
    );
  }

  if (view === "name") {
    const valid = NAME.test(name) && !name.includes("--");
    const tag = !valid || !check ? null : check.available ? "Available" : check.reason === "taken" ? "Taken" : "Not allowed";
    return (
      <>
        <div className={cn("flex flex-col gap-3.5", RISE_340)}>
          <WizardField label="Your address" hint="3 to 20 lowercase letters, digits or dashes.">
            <span className="flex h-[52px] items-center gap-0.5 rounded-2xl border-2 border-accent-fill bg-surface pr-3 pl-[18px]">
              <input
                autoFocus
                aria-label="Name"
                value={name}
                onChange={(event) => setName(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 20))}
                className="bg-transparent font-mono text-base outline-none"
                style={{ width: `${Math.max(name.length, 3)}ch` }}
              />
              <span className="flex-1 font-mono text-base text-fg-2">.homeio.me</span>
              {tag ? (
                <span className={cn("flex h-[26px] items-center rounded-full px-2.5 text-[12.5px] font-extrabold", check?.available ? "bg-ok-soft text-ok-ink" : "bg-danger-soft text-danger-ink")}>{tag}</span>
              ) : null}
            </span>
          </WizardField>
          <div className="flex flex-col rounded-[18px] bg-hover">
            {[
              ["Homeio", `${name || "ahmed"}.homeio.me`],
              ["An app you open from outside", `jellyfin.${name || "ahmed"}.homeio.me`],
            ].map(([k, v]) => (
              <span key={k} className="flex min-h-[52px] items-center gap-3 px-4">
                <span className="flex-1 text-sm font-bold">{k}</span>
                <span className="truncate font-mono text-[13.5px] text-fg-2">{v}</span>
              </span>
            ))}
          </div>
          {error ? <StepError>{error}</StepError> : null}
        </div>
        <StepFooter next="Reserve and connect" nextDisabled={!check?.available} onNext={() => void reserve()} onBack={() => go(account ? "pick" : "code")} />
      </>
    );
  }

  // connecting, on, error: the progress list.
  const shown = view === "on" ? "on" : progress;
  const rows: { label: string; detail: string; state: "done" | "now" | "later" | "fail" }[] = [
    { label: "Account verified", detail: email || account?.email || "", state: "done" },
    { label: "Name reserved", detail: shownDomain, state: shown === "reserving" ? "now" : shown === "failed" && !domain ? "fail" : "done" },
    { label: "Certificate issued", detail: shown === "failed" ? "No answer from outside" : "Kept on this server", state: shown === "on" ? "done" : shown === "certificate" ? "now" : shown === "failed" && domain ? "fail" : "later" },
    { label: "Reachable from outside", detail: shown === "on" ? "Checked from outside" : "", state: shown === "on" ? "done" : "later" },
  ];
  return (
    <>
      <div className={cn("flex flex-col gap-3.5", RISE_340)}>
        <ol aria-label="Connecting your address" className="flex flex-col gap-0.5 rounded-[20px] bg-hover px-4 py-2.5">
          {rows.map((row) => (
            <li key={row.label} className="flex h-11 items-center gap-3">
              <span
                aria-hidden
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full text-white",
                  row.state === "done" && "bg-[#16A34A]",
                  row.state === "now" && "bg-accent-fill",
                  row.state === "fail" && "bg-[#E5484D]",
                  row.state === "later" && "border-2 border-line-strong",
                )}
              >
                {row.state === "done" ? <Check className="size-[13px]" strokeWidth={3.4} /> : null}
                {row.state === "now" ? <span className="size-3 animate-spin rounded-full border-2 border-white border-t-transparent" /> : null}
                {row.state === "fail" ? <span className="text-xs font-black">!</span> : null}
              </span>
              <span className={cn("flex-1 text-[15px]", row.state === "now" || row.state === "fail" ? "font-extrabold" : "font-semibold", row.state === "later" && "text-fg-2")}>{row.label}</span>
              {row.state !== "later" ? <span className="truncate text-[13px] font-semibold text-fg-2">{row.detail}</span> : null}
            </li>
          ))}
        </ol>
        {view === "connecting" ? (
          <p role="status" className="text-[13.5px] leading-snug font-semibold text-fg-2">
            Stay on this page: setup goes on once the address answers, so you know right away that it works. Usually under a minute.
          </p>
        ) : null}
        {view === "on" ? (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center gap-2.5">
              <span className="flex h-12 min-w-0 flex-1 items-center truncate rounded-[14px] border border-line-strong bg-surface px-4 font-mono text-[15px]">https://{shownDomain}</span>
              <button type="button" className="h-11 rounded-full bg-window-control px-5 text-[15px] font-bold hover:bg-hover" onClick={() => void copyAndTell(`https://${shownDomain}`)}>Copy</button>
              <a href={`https://${shownDomain}`} target="_blank" rel="noreferrer" className="flex h-11 items-center rounded-full bg-window-control px-5 text-[15px] font-bold hover:bg-hover">Open</a>
            </div>
            {account ? <p className="text-[13.5px] font-semibold text-fg-2">Free until {dateOf(account.accessUntil)}. No card until then.</p> : null}
          </div>
        ) : null}
        {view === "error" ? (
          <div role="alert" className="flex gap-3 rounded-[18px] bg-danger-soft px-4 py-3.5 text-[13.5px] leading-snug font-semibold text-danger-ink">
            <span className="text-lg font-black">!</span>
            <span className="flex flex-col gap-0.5">
              <span className="text-[15px] font-extrabold">{error ?? "The address does not answer"}</span>
              <span>You can try again now, or set it up later in Settings › Network › Remote access.</span>
            </span>
          </div>
        ) : null}
      </div>
      {view === "connecting" ? <StepFooter next="Continue" nextDisabled onNext={() => undefined} /> : null}
      {view === "on" ? <StepFooter next="Continue" onNext={() => void onDone({ remote: shownDomain, remoteDomain: shownDomain })} /> : null}
      {view === "error" ? <StepFooter next="Try again" busy={busy} onNext={() => void run(retry)} onBack={later} backLabel="Set up later" /> : null}
    </>
  );
}
