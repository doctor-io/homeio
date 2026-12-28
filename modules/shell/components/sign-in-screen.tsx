"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Check, Eye, EyeOff, LogOut } from "@/components/icons/platform-icons";
import { useDomTheme } from "@/hooks/useDomTheme";
import { wallpaperVars } from "@/lib/desktop/appearance";
import type { LoginResponseData, TwoFactorErrorCode } from "@/lib/shared/contracts/auth";
import { useDesktopPreferences } from "@/hooks/useDesktopPreferences";
import { formatShortTime } from "@/lib/desktop/clock-format";
import { cn } from "@/lib/utils";
import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";

// The lock screen and the sign-in page are one screen ("Lock screen", "Sign
// in", "two-factor code" and "backup code" on the canvas): the wallpaper, a big
// clock, the person's avatar and name, and a single password field. Before
// sign-in it shows nothing about the server, since it is reachable from the
// public tunnel hostname.

const RESTORE_BANNER_KEY = "homeio:restore-banner";
const DEFAULT_RETRY_DELAY_SECONDS = 3;
const DEMO_USERNAME = "homeio";
const DEMO_PASSWORD = "homeio26";
/** Matches the blur/zoom hand-off to the desktop on the "Unlock" board. */
const UNLOCK_EXIT_MS = 420;

type Step =
  | { kind: "password" }
  | { kind: "code"; partialAuthToken: string; passkeyAvailable?: boolean }
  | { kind: "backup"; partialAuthToken: string; passkeyAvailable?: boolean };

type SignInScreenProps = {
  /** The stored wallpaper; the Homeio one follows the theme. */
  wallpaper: string;
  /** Known when the server has one account: then no username field. */
  username: string | null;
  isDemoMode?: boolean;
} & (
  | { mode: "login" }
  | {
      mode: "unlock";
      onUnlock: (password: string) => Promise<void>;
      /** Called once the unlock animation has played. */
      onUnlocked: () => void;
      onSignOut: () => Promise<void>;
    }
);

function describeTotpError(code: TwoFactorErrorCode | undefined, fallback: string) {
  switch (code) {
    case "invalid_totp":
      return "That code doesn't match. Check the time on your device and try again.";
    case "invalid_backup_code":
      return "That backup code isn't valid or has already been used.";
    case "partial_auth_expired":
      return "Your sign-in window expired. Enter your password again.";
    case "partial_auth_consumed":
      return "This sign-in attempt was already finalised. Start over.";
    case "too_many_attempts":
      return "Too many attempts. Wait a moment before trying again.";
    default:
      return fallback;
  }
}

function displayName(username: string) {
  return username.replace(/\b([a-z])/gi, (letter) => letter.toUpperCase());
}

function useNow() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 10_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

const GLASS =
  "border border-[var(--lock-edge)] bg-[var(--lock-glass)] text-[var(--lock-text)] backdrop-blur-[24px] backdrop-saturate-[1.8]";
const LINK = "font-bold text-white [text-shadow:0_1px_8px_rgba(0,0,0,0.35)] hover:underline";

export function SignInScreen(props: SignInScreenProps) {
  const { wallpaper, username: knownUsername, isDemoMode = false } = props;
  const theme = useDomTheme();
  const router = useRouter();
  const searchParams = useSearchParams();
  const now = useNow();
  const { timeFormat } = useDesktopPreferences().preferences;
  const nextPath = useMemo(() => {
    const requested = searchParams.get("next") ?? "/";
    return requested.startsWith("/") && !requested.startsWith("//") ? requested : "/";
  }, [searchParams]);

  const [username, setUsername] = useState(
    () => (isDemoMode ? DEMO_USERNAME : (knownUsername ?? searchParams.get("username")?.trim().toLowerCase() ?? "")),
  );
  const [password, setPassword] = useState(() => (isDemoMode ? DEMO_PASSWORD : ""));
  const [code, setCode] = useState("");
  const [step, setStep] = useState<Step>({ kind: "password" });
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLeaving, setIsLeaving] = useState(false);
  const [isPasswordVisible, setIsPasswordVisible] = useState(false);
  const [retryCountdown, setRetryCountdown] = useState(0);
  const [showRestoreBanner, setShowRestoreBanner] = useState(false);
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(RESTORE_BANNER_KEY)) {
        window.localStorage.removeItem(RESTORE_BANNER_KEY);
        setShowRestoreBanner(true);
      }
    } catch {
      // Best-effort only.
    }
  }, []);

  useEffect(() => {
    if (retryCountdown <= 0) return;
    const timer = window.setTimeout(() => setRetryCountdown((value) => Math.max(0, value - 1)), 1_000);
    return () => window.clearTimeout(timer);
  }, [retryCountdown]);

  useEffect(() => {
    if (step.kind !== "password") codeInput.current?.focus();
  }, [step.kind]);

  /** The lock screen grows, blurs and fades while the desktop comes into focus. */
  function leave(then: () => void) {
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
    setIsLeaving(true);
    window.setTimeout(then, reduced ? 0 : UNLOCK_EXIT_MS);
  }

  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password.trim() || retryCountdown > 0) return;
    setError(null);
    setIsSubmitting(true);

    try {
      if (props.mode === "unlock") {
        await props.onUnlock(password);
        setPassword("");
        leave(props.onUnlocked);
        return;
      }

      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim().toLowerCase(), password }),
      });

      if (!response.ok) {
        const json = (await response.json().catch(() => ({}))) as {
          error?: string;
          retryAfterSeconds?: number;
        };
        const header = Number.parseInt(response.headers.get("retry-after") ?? "", 10);
        const retryAfter =
          Number.isFinite(header) && header > 0
            ? header
            : json.retryAfterSeconds && json.retryAfterSeconds > 0
              ? json.retryAfterSeconds
              : response.status === 401
                ? DEFAULT_RETRY_DELAY_SECONDS
                : 0;
        if (retryAfter > 0) setRetryCountdown(retryAfter);
        throw new Error(json.error ?? "That password didn't work.");
      }

      const payload = (await response.json().catch(() => ({}))) as { data?: LoginResponseData };
      if (payload.data && "requiresTotp" in payload.data) {
        setStep({ kind: "code", partialAuthToken: payload.data.partialAuthToken, passkeyAvailable: payload.data.passkeyAvailable });
        setCode("");
        return;
      }

      leave(() => {
        router.replace(nextPath);
        router.refresh();
      });
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Sign-in failed");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function submitCode(value: string) {
    if (step.kind === "password" || !value.trim()) return;
    setError(null);
    setIsSubmitting(true);

    try {
      const response = await fetch("/api/v1/auth/login/totp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ partialAuthToken: step.partialAuthToken, code: value.trim() }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        code?: TwoFactorErrorCode;
      };

      if (!response.ok) {
        if (payload.code === "partial_auth_expired" || payload.code === "partial_auth_consumed") {
          backToPassword();
        }
        setCode("");
        throw new Error(describeTotpError(payload.code, payload.error ?? "Sign-in failed"));
      }

      leave(() => {
        router.replace(nextPath);
        router.refresh();
      });
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Sign-in failed");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function submitPasskey() {
    if (step.kind === "password" || !step.passkeyAvailable || isSubmitting) return;
    setError(null);
    setIsSubmitting(true);
    try {
      const token = step.partialAuthToken;
      const post = async (body: object) => {
        const response = await fetch("/api/v1/auth/login/totp", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, partialAuthToken: token }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? "Passkey sign-in failed");
        return result.data;
      };
      const { startAuthentication } = await import("@simplewebauthn/browser");
      const optionsJSON = await post({ action: "passkey-options" });
      const assertion = await startAuthentication({ optionsJSON });
      await post({ action: "passkey-verify", response: assertion });
      leave(() => { router.replace(nextPath); router.refresh(); });
    } catch (error) {
      setError(error instanceof Error ? error.message : "Passkey sign-in failed. Use your authenticator or backup code.");
    } finally { setIsSubmitting(false); }
  }

  function backToPassword() {
    setStep({ kind: "password" });
    setCode("");
    setPassword("");
    setError(null);
  }

  const name = knownUsername ?? (username.trim() || null);
  const dark = theme === "dark";

  return (
    <div
      className={cn(
        "fixed inset-0 z-[500] overflow-hidden font-sans text-white tabular-nums",
        "transition-[opacity,scale,filter] duration-[420ms] ease-[var(--ease-open)]",
        isLeaving && "pointer-events-none scale-[1.06] opacity-0 blur-[12px]",
      )}
      style={
        {
          "--lock-glass": dark ? "rgba(22, 23, 28, 0.55)" : "rgba(255, 255, 255, 0.55)",
          "--lock-glass-strong": dark ? "rgba(22, 23, 28, 0.72)" : "rgba(255, 255, 255, 0.78)",
          "--lock-edge": dark ? "rgba(255, 255, 255, 0.1)" : "rgba(255, 255, 255, 0.7)",
          "--lock-text": dark ? "#f2f3f5" : "#111318",
        } as React.CSSProperties
      }
    >
      <div
        aria-hidden
        className="absolute inset-0 scale-[1.04] bg-bg bg-[image:var(--wallpaper)] bg-cover bg-center dark:bg-[image:var(--wallpaper-dark)]"
        style={wallpaperVars(wallpaper) as React.CSSProperties}
      />
      <div aria-hidden className={cn("absolute inset-0", dark ? "bg-[rgba(5,6,9,0.28)]" : "bg-[rgba(20,12,4,0.12)]")} />
      <div
        aria-hidden
        className="absolute inset-x-0 bottom-0 h-[420px]"
        style={{
          background: `linear-gradient(180deg, transparent 0%, ${dark ? "rgba(0,0,0,0.45)" : "rgba(40,20,4,0.38)"} 100%)`,
        }}
      />

      <header className="absolute top-6 right-7 left-7 flex items-center justify-between">
        <span className={cn(GLASS, "flex h-11 items-center gap-2.5 rounded-full pr-4 pl-1.5 text-[15px] font-extrabold")}>
          <span className="flex size-8 items-center justify-center rounded-[10px] bg-accent-fill text-white">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z" />
            </svg>
          </span>
          homeio
        </span>
        <span className={cn(GLASS, "flex h-11 items-center gap-2 rounded-full px-4 text-sm font-bold")}>
          <span className="animate-homeio-pulse size-2 rounded-full bg-ok shadow-[0_0_0_3px_rgba(34,197,94,0.25)]" />
          Online
        </span>
      </header>

      <div className="absolute inset-x-0 top-[118px] flex flex-col items-center [text-shadow:0_2px_24px_rgba(0,0,0,0.22)]">
        <span className="text-[22px] font-bold tracking-[0.01em]">
          {now ? now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }) : " "}
        </span>
        <span className="mt-0.5 text-[clamp(96px,14vw,196px)] leading-[0.95] font-bold tracking-[-0.055em]">
          {now ? formatShortTime(now, timeFormat) : " "}
        </span>
      </div>

      <div className="absolute bottom-24 left-1/2 flex w-[min(340px,calc(100vw-32px))] -translate-x-1/2 flex-col items-center gap-3">
        {showRestoreBanner ? (
          <p className={cn(GLASS, "mb-2 rounded-2xl px-4 py-2.5 text-center text-sm font-semibold")}>
            Restore finished. Sign in with the password that was active when the backup was taken.
          </p>
        ) : null}

        <span className="flex size-[76px] items-center justify-center rounded-full bg-accent-fill text-[32px] font-extrabold shadow-[0_0_0_4px_rgba(255,255,255,0.85),0_12px_30px_rgba(0,0,0,0.25)]">
          {name ? name.charAt(0).toUpperCase() : <HomeioIcon name="system" size={44} />}
        </span>
        <span className="text-xl font-extrabold [text-shadow:0_1px_10px_rgba(0,0,0,0.3)]">
          {name ? displayName(name) : "Welcome back"}
        </span>

        {step.kind === "password" ? (
          <form onSubmit={submitPassword} aria-label={props.mode === "unlock" ? "Unlock" : "Sign in"} className="flex w-full flex-col items-center gap-3">
            {props.mode === "login" && searchParams.get("signedOut") ? (
              <span role="status" className={cn(GLASS, "flex h-[34px] items-center gap-2 rounded-full pr-3.5 pl-2.5 text-sm font-bold")}>
                <Check className="size-4" strokeWidth={2.6} />
                You&apos;re signed out.
              </span>
            ) : null}
            {knownUsername === null && !isDemoMode ? (
              <label className={cn(GLASS, "flex h-[54px] w-full items-center rounded-full bg-[var(--lock-glass-strong)] px-[18px]")}>
                <span className="sr-only">Username</span>
                <input
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="Username"
                  className="min-w-0 flex-1 bg-transparent text-base font-semibold text-[var(--lock-text)] outline-none placeholder:text-[var(--lock-text)]/55"
                  autoFocus
                />
              </label>
            ) : null}
            <label className={cn(GLASS, "flex h-[54px] w-full items-center gap-2.5 rounded-full bg-[var(--lock-glass-strong)] pr-1.5 pl-[18px]")}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0">
                <rect x="5" y="11" width="14" height="10" rx="2.5" />
                <path d="M8 11V8a4 4 0 0 1 8 0v3" />
              </svg>
              <span className="sr-only">Password</span>
              <input
                type={isPasswordVisible ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setError(null);
                }}
                placeholder="Password"
                aria-invalid={error ? true : undefined}
                className="min-w-0 flex-1 bg-transparent text-base font-semibold text-[var(--lock-text)] outline-none placeholder:text-[var(--lock-text)]/55"
                autoFocus={knownUsername !== null || isDemoMode}
              />
              <button
                type="button"
                aria-label={isPasswordVisible ? "Hide password" : "Show password"}
                onClick={() => setIsPasswordVisible((value) => !value)}
                className="flex size-9 shrink-0 items-center justify-center rounded-full opacity-70 hover:opacity-100"
              >
                {isPasswordVisible ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}
              </button>
              <button
                type="submit"
                aria-label={
                  retryCountdown > 0
                    ? `Try again in ${retryCountdown}s`
                    : props.mode === "unlock"
                      ? "Unlock"
                      : "Sign in"
                }
                disabled={isSubmitting || !password.trim() || retryCountdown > 0}
                className="flex size-[42px] shrink-0 items-center justify-center rounded-full bg-accent-fill text-white transition-[background-color,transform] hover:bg-accent-hover active:scale-95 disabled:opacity-60"
              >
                {isSubmitting ? (
                  <span className="animate-homeio-spin size-[18px] rounded-full border-[2.5px] border-white border-t-transparent" />
                ) : retryCountdown > 0 ? (
                  <span className="text-sm font-extrabold">{retryCountdown}</span>
                ) : (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M5 12h14M13 6l6 6-6 6" />
                  </svg>
                )}
              </button>
            </label>
          </form>
        ) : (
          <form
            aria-label={step.kind === "code" ? "Two-factor code" : "Backup code"}
            className="flex w-full flex-col items-center gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submitCode(code);
            }}
          >
            <span className="text-[15px] font-semibold [text-shadow:0_1px_8px_rgba(0,0,0,0.35)]">
              {step.kind === "code"
                ? "Enter the 6-digit code from your authenticator app"
                : "Enter one of your backup codes"}
            </span>
            {step.kind === "code" ? (
              <label className="relative flex items-center gap-2">
                <span className="sr-only">Two-factor code</span>
                <input
                  ref={codeInput}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={(event) => {
                    const digits = event.target.value.replace(/\D/g, "").slice(0, 6);
                    setCode(digits);
                    if (digits.length === 6) void submitCode(digits);
                  }}
                  className="absolute inset-0 opacity-0"
                  disabled={isSubmitting}
                />
                {Array.from({ length: 6 }).map((_, index) => (
                  <span key={index} className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className={cn(
                        GLASS,
                        "flex h-[60px] w-[50px] items-center justify-center rounded-2xl bg-[var(--lock-glass-strong)] text-[26px] font-extrabold",
                        index === code.length && "border-2 border-accent-fill",
                      )}
                    >
                      {code[index] ?? ""}
                    </span>
                    {index === 2 ? <span aria-hidden className="h-[3px] w-2.5 rounded-full bg-white/70" /> : null}
                  </span>
                ))}
              </label>
            ) : (
              <label className={cn(GLASS, "flex h-[54px] w-full items-center gap-2.5 rounded-full bg-[var(--lock-glass-strong)] pr-1.5 pl-[18px]")}>
                <HomeioIcon name="backup-code" size={26} />
                <span className="sr-only">Backup code</span>
                <input
                  ref={codeInput}
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  autoComplete="one-time-code"
                  spellCheck={false}
                  placeholder="XXXXXXXXXX"
                  className="min-w-0 flex-1 bg-transparent font-mono text-[17px] font-medium tracking-[0.08em] text-[var(--lock-text)] uppercase outline-none placeholder:text-[var(--lock-text)]/45"
                />
                <button
                  type="submit"
                  aria-label="Sign in"
                  disabled={isSubmitting || !code.trim()}
                  className="flex size-[42px] shrink-0 items-center justify-center rounded-full bg-accent-fill text-white hover:bg-accent-hover disabled:opacity-60"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M5 12h14M13 6l6 6-6 6" />
                  </svg>
                </button>
              </label>
            )}
            {step.passkeyAvailable && typeof window !== "undefined" && window.isSecureContext && typeof window.PublicKeyCredential !== "undefined" ? (
              <button type="button" className={LINK} disabled={isSubmitting} onClick={() => void submitPasskey()}>
                Use a passkey (fingerprint, PIN or security key)
              </button>
            ) : null}
            <span className="flex gap-[18px] text-sm">
              <button
                type="button"
                className={LINK}
                disabled={isSubmitting}
                onClick={() => {
                  setCode("");
                  setError(null);
                  setStep(
                    step.kind === "code"
                      ? { kind: "backup", partialAuthToken: step.partialAuthToken, passkeyAvailable: step.passkeyAvailable }
                      : { kind: "code", partialAuthToken: step.partialAuthToken, passkeyAvailable: step.passkeyAvailable },
                  );
                }}
              >
                {step.kind === "code" ? "Use a backup code" : "Use your authenticator app"}
              </button>
              <span aria-hidden className="opacity-60">·</span>
              <button type="button" className={LINK} disabled={isSubmitting} onClick={backToPassword}>
                Back
              </button>
            </span>
          </form>
        )}

        <p
          role="alert"
          className={cn(
            "min-h-5 max-w-full text-center text-sm font-bold [text-shadow:0_1px_8px_rgba(0,0,0,0.45)]",
            error || retryCountdown > 0 ? "text-[#ffd0d0]" : "text-transparent",
          )}
        >
          {/* During the pause after a miss, say so: a try now is refused, not wrong. */}
          {retryCountdown > 0 && step.kind === "password"
            ? `${error ? error.replace(/\.?$/, ". ") : ""}Try again in ${retryCountdown}s.`
            : (error ?? "")}
        </p>
      </div>

      {props.mode === "unlock" ? (
        <button
          type="button"
          onClick={() => void props.onSignOut()}
          className={cn(GLASS, "absolute bottom-7 left-7 flex h-12 items-center gap-2 rounded-full pr-5 pl-4 text-sm font-extrabold hover:bg-[var(--lock-glass-strong)]")}
        >
          <LogOut className="size-[18px]" strokeWidth={2.4} />
          Sign out
        </button>
      ) : null}
    </div>
  );
}
