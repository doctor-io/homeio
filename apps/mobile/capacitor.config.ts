import type { CapacitorConfig } from "@capacitor/cli";
import { KeyboardResize } from "@capacitor/keyboard";

/**
 * The launcher (Connect / server-picker UI) is bundled and served locally.
 * Once the user picks a server, the WebView navigates to the remote Homeio
 * origin (a tailnet `*.ts.net` MagicDNS name or a `100.x` tailnet IP). Those
 * hosts must be listed in `server.allowNavigation` so the navigation stays
 * inside the app instead of opening an external browser.
 *
 * Because the WebView ends up *on the server's own origin*, the `homeio_session`
 * cookie is first-party and the terminal WebSocket / SSE / uploads all work
 * with no CORS configuration.
 */
const config: CapacitorConfig = {
  appId: "io.homeio.app",
  appName: "Homeio",
  webDir: "dist",
  server: {
    androidScheme: "https",
    // Tailnet hosts the WebView is allowed to navigate to in-app.
    // `*.ts.net` covers MagicDNS names; `100.*` covers raw tailnet IPs.
    allowNavigation: ["*.ts.net", "100.*"],
  },
  // Native plugins the Homeio web shell calls through the Capacitor bridge
  // (lib/client/native.ts): haptics, status bar, keyboard, splash, share.
  plugins: {
    StatusBar: { overlaysWebView: true, style: "DARK" },
    // The server's shell hides it once Home is ready; the cap is a fallback
    // for a server that is not reachable.
    SplashScreen: { launchAutoHide: true, launchShowDuration: 1500, showSpinner: false },
    // Native resize by default, so the app's own screens (Connect, sign-in)
    // keep their fields above the keyboard. The server's shell switches iOS
    // to "none" while it is mounted and lifts content by --keyboard-inset.
    Keyboard: { resize: KeyboardResize.Native, resizeOnFullScreen: true },
  },
};

export default config;
