/**
 * Native platform features for the handheld shell. Inside the Homeio iOS and
 * Android app (Capacitor) the bridge exposes the native plugins on
 * window.Capacitor.Plugins, even on the server's own pages; in a browser the
 * Web APIs stand in where one exists (Vibration, Web Share, Screen Wake
 * Lock), and anything else is a no-op.
 */

type Listener = { remove: () => Promise<void> | void };
type PluginMap = {
  Haptics?: {
    impact?: (options: { style: "LIGHT" | "MEDIUM" | "HEAVY" }) => Promise<void>;
    selectionChanged?: () => Promise<void>;
    selectionStart?: () => Promise<void>;
    notification?: (options: { type: "SUCCESS" | "WARNING" | "ERROR" }) => Promise<void>;
  };
  StatusBar?: {
    setStyle?: (options: { style: "DARK" | "LIGHT" | "DEFAULT" }) => Promise<void>;
    setOverlaysWebView?: (options: { overlay: boolean }) => Promise<void>;
  };
  SplashScreen?: { hide?: (options?: { fadeOutDuration?: number }) => Promise<void> };
  Keyboard?: {
    addListener?: (event: string, handler: (info: { keyboardHeight?: number }) => void) => Promise<Listener> | Listener;
    setAccessoryBarVisible?: (options: { isVisible: boolean }) => Promise<void>;
    setResizeMode?: (options: { mode: "native" | "body" | "ionic" | "none" }) => Promise<void>;
  };
  App?: {
    addListener?: (event: string, handler: (state: { isActive?: boolean; canGoBack?: boolean }) => void) => Promise<Listener> | Listener;
    minimizeApp?: () => Promise<void>;
  };
  Share?: { share?: (options: { title?: string; text?: string; url?: string; dialogTitle?: string }) => Promise<unknown> };
};

function plugins(): PluginMap {
  if (typeof window === "undefined") return {};
  return (window as unknown as { Capacitor?: { Plugins?: PluginMap } }).Capacitor?.Plugins ?? {};
}

function nativePlatform(): string | null {
  if (typeof window === "undefined") return null;
  const capacitor = (window as unknown as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  return capacitor?.getPlatform?.() ?? null;
}

export function isNativeApp() {
  if (typeof window === "undefined") return false;
  const capacitor = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(capacitor?.isNativePlatform?.());
}

const quiet = (promise: Promise<unknown> | undefined) => { void promise?.catch(() => undefined); };

function vibrate(pattern: number | number[]) {
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(pattern);
}

export type HapticKind = "light" | "medium" | "selection" | "success" | "warning" | "error";

/** A short tap of feedback, matched to what happened. */
export function haptic(kind: HapticKind = "light") {
  const haptics = plugins().Haptics;
  if (haptics) {
    if (kind === "selection") quiet(haptics.selectionChanged?.());
    else if (kind === "success" || kind === "warning" || kind === "error") quiet(haptics.notification?.({ type: kind.toUpperCase() as "SUCCESS" }));
    else quiet(haptics.impact?.({ style: kind === "medium" ? "MEDIUM" : "LIGHT" }));
    return;
  }
  vibrate({ light: 8, medium: 14, selection: 4, success: [8, 40, 8], warning: [14, 60, 14], error: [20, 50, 20, 50, 20] }[kind]);
}

/** Whether a native share sheet is available. */
export function canShare() {
  if (plugins().Share?.share) return true;
  return typeof navigator !== "undefined" && typeof navigator.share === "function";
}

/** Opens the system share sheet. Resolves false when there is none or it failed. */
export async function share(data: { title?: string; text?: string; url?: string }) {
  try {
    const native = plugins().Share;
    if (native?.share) {
      await native.share({ ...data, dialogTitle: data.title });
      return true;
    }
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      await navigator.share(data);
      return true;
    }
  } catch {
    // Dismissed or refused: nothing to report.
  }
  return false;
}

/** Light status bar text over a dark backdrop (the wallpaper), dark text over a light screen. */
export function setStatusBarContent(content: "light" | "dark") {
  quiet(plugins().StatusBar?.setStyle?.({ style: content === "light" ? "DARK" : "LIGHT" }));
}

type NativeShellOptions = {
  /** Android back button or gesture: return true when it was handled. */
  onBack: () => boolean;
  /** The app came back to the foreground. */
  onResume: () => void;
};

/**
 * Wires the app shell to the platform: draws under the status bar, hides the
 * splash screen, exposes the on-screen keyboard height as --keyboard-inset,
 * and forwards back and resume. Returns a cleanup.
 *
 * Keyboard: only on iOS does the shell take over. While it is mounted the
 * WebView stops resizing (setResizeMode "none") and the shell lifts content
 * by --keyboard-inset; the app's own screens (Connect, sign-in) keep the
 * native resize, which is restored on cleanup. Android keeps adjustResize,
 * so the WebView already shrinks and no inset is added on top of it.
 */
export function connectNativeShell({ onBack, onResume }: NativeShellOptions) {
  const { StatusBar, SplashScreen, Keyboard, App } = plugins();
  const root = document.documentElement;
  const listeners: Array<Promise<Listener> | Listener | undefined> = [];

  quiet(StatusBar?.setOverlaysWebView?.({ overlay: true }));
  quiet(SplashScreen?.hide?.({ fadeOutDuration: 250 }));
  quiet(Keyboard?.setAccessoryBarVisible?.({ isVisible: false }));
  const ownsKeyboard = nativePlatform() === "ios";
  if (ownsKeyboard) quiet(Keyboard?.setResizeMode?.({ mode: "none" }));

  const setKeyboard = (height: number) => {
    root.style.setProperty("--keyboard-inset", `${Math.max(0, Math.round(height))}px`);
    root.toggleAttribute("data-keyboard-open", height > 0);
  };
  if (ownsKeyboard) {
    listeners.push(Keyboard?.addListener?.("keyboardWillShow", (info) => setKeyboard(info.keyboardHeight ?? 0)));
    listeners.push(Keyboard?.addListener?.("keyboardWillHide", () => setKeyboard(0)));
  }
  listeners.push(App?.addListener?.("appStateChange", (state) => { if (state.isActive) onResume(); }));
  listeners.push(App?.addListener?.("backButton", () => {
    if (!onBack()) quiet(App?.minimizeApp?.());
  }));

  // In a browser, the visual viewport shrinks when the keyboard opens.
  const viewport = typeof window !== "undefined" ? window.visualViewport : null;
  const onViewport = () => {
    if (!viewport || Keyboard) return;
    setKeyboard(window.innerHeight - viewport.height - viewport.offsetTop);
  };
  viewport?.addEventListener("resize", onViewport);
  const onVisible = () => { if (document.visibilityState === "visible") onResume(); };
  document.addEventListener("visibilitychange", onVisible);

  return () => {
    viewport?.removeEventListener("resize", onViewport);
    document.removeEventListener("visibilitychange", onVisible);
    for (const listener of listeners) {
      void Promise.resolve(listener).then((handle) => handle?.remove()).catch(() => undefined);
    }
    root.style.removeProperty("--keyboard-inset");
    root.removeAttribute("data-keyboard-open");
    if (ownsKeyboard) quiet(Keyboard?.setResizeMode?.({ mode: "native" }));
  };
}

type WakeLockSentinelLike = { release: () => Promise<void>; released?: boolean };

/**
 * Keeps the screen on while `active`, re-taking the lock when the page comes
 * back (the browser drops it when hidden). Returns a cleanup.
 */
export function keepScreenOn() {
  const wakeLock = typeof navigator !== "undefined"
    ? (navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> } }).wakeLock
    : undefined;
  if (!wakeLock) return () => undefined;
  let sentinel: WakeLockSentinelLike | null = null;
  let stopped = false;
  const take = () => {
    if (stopped || document.visibilityState !== "visible") return;
    wakeLock.request("screen").then((lock) => {
      if (stopped) void lock.release();
      else sentinel = lock;
    }).catch(() => undefined);
  };
  const onVisible = () => take();
  take();
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", onVisible);
    void sentinel?.release().catch(() => undefined);
  };
}
