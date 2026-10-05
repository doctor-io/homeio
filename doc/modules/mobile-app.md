# Mobile app

A [Capacitor](https://capacitorjs.com/) shell for Android and iOS. It is not a
second implementation of Homeio: it opens on a small bundled launcher, and once
a server is chosen the WebView navigates onto **that server's own origin**, where
the existing web app runs first-party — its `/login` page handles credentials and
TOTP, and the session cookie, terminal WebSocket, SSE and uploads all work with
no CORS and no auth bridging.

Network reachability comes from the official Tailscale app or from a public URL;
the shell does not embed a tunnel and never stores a password.

---

## The two halves, and the seam between them

The app lives in its own repository — **[doctor-io/homeio-mobile](https://github.com/doctor-io/homeio-mobile)**
(private) — because it ships on a different clock: signed APKs, store metadata, a
keystore that does not belong in a public repo, and push work that touches no
server code.

| Half | Repository | Owns |
|---|---|---|
| Launcher | `homeio-mobile` → `src/` | Server list, reachability probes, app settings storage |
| Native shell | `homeio-mobile` → `native/android/` | Back button, downloads, app lock, the settings bridge, the phone-UI fallback, the push connection |

**The phone web UI (`/m`, `modules/phone/`) was removed from v2.0 on
2026-10-05.** Phones get their screens from the app itself (the "Homeio phone
app" pages of the redesign canvas). Until the app draws them, its launcher still
opens `<origin>/m`, gets a 404 and falls back to `<origin>/` (point 4 below),
which shows the desktop. The app should open its own home screen instead; that
change lives in `homeio-mobile`.

---

## Contract between the app and the server

Points where one side depends on the other (1–3, 5 and 6 went away with `/m`), and they now live in **separate
repositories**. Neither compiler can see them, and no test fails when one moves —
a break shows up as a dead button on someone's phone. Change either side and
change both, in both repos, in the same sitting.

| # | App side | Server side | If it breaks |
|---|---|---|---|
| 4 | `MainActivity` catches a main-frame **404 on `/m`** and loads `<origin>/` | `/m` no longer exists on v2.0 servers | Without the fallback, every v2.0 server shows a raw 404 in the app |
| 7 | `PushService` subscribes to `<url>/<topic>/json` | `GET /api/v1/settings/push` returning the same `ntfyUrl` and `ntfyTopic` the dispatcher publishes to | The phone listens to an address nothing publishes to, silently |
| 8 | `PushService` treats the tag `homeio-ping` as "go and read `GET /api/v1/notifications`" | `push-service.ts` tagging a content-free push with `PING_TAG` | Every alert reads "New notification" and never says what happened |

Point 7 fails the same quiet way point 4 does: nothing errors, the alert
simply never arrives. The "Notifications on this phone" switch that subscribed
the phone lived on `/m/settings`; it has to move into the app's own settings.

The `HomeioApp` JavaScript bridge is still exposed to **every page the WebView
loads**, including a server that has been compromised, and no server page calls
it any more. When the app draws its own settings, the bridge can go.

---

## Native behaviour, and why each piece is native

Every item here was tried in JavaScript first and could not live there — the
launcher's listeners die the moment the WebView navigates onto a server.

- **Back button** — Capacitor's handler does `canGoBack ? goBack() : nothing`
  once a page has no JS listener, which left Back dead on a server's first page.
  `MainActivity` handles it: history, then the launcher, then exit.
- **Downloads** — a WebView does nothing with a `Content-Disposition:
  attachment` response unless the activity sets a `DownloadListener`. Downloads
  go to Android's `DownloadManager` with the session cookie copied onto the
  request, and the filename parsed from the header rather than guessed from the
  MIME type.
- **App lock** — optional biometric gate on cold start and after a minute away.
  Absence is timed from `ACTION_SCREEN_OFF`, not from the activity lifecycle:
  behind the keyguard Android starts and stops the activity every 40–90 ms, and
  each cycle would reset the clock.
- **Phone-UI fallback** — see contract point 4. The launcher cannot detect a
  missing `/m` itself, because its probe is cross-origin and a `no-cors`
  response is opaque.
- **In-app navigation** — `allowNavigation` is baked in at build time, so a
  server on an mDNS name, a LAN address or the owner's own domain was handed to
  the external browser. `MainActivity` overrides `shouldOverrideUrlLoading` and
  keeps navigation in-app for any origin in the **saved server list**, which is
  the allowlist this document always described. It matters most on a pairing
  scan: the code is single use, so leaving for Chrome spent it there and put the
  session in the wrong browser. Anything that is not a saved server still opens
  externally.
- **Settings bridge** — no longer called by the server since `/m` went; see
  the note under the contract.
- **Push, ping mode** — by default the push carries no alert text at all: the
  relay is told that something happened, at what severity, and nothing else.
  `PushService` then fetches the real notification from the user's own Homeio,
  with the session cookie taken from the WebView's store, and shows that. When
  the server cannot be reached — phone off the tailnet, session expired — it
  falls back to the generic text, so an alert is degraded but never lost. The
  origin it resolves against is captured from the WebView at subscribe time,
  not from the page: the bridge is reachable from every page loaded, and a page
  that could name the server could name someone else's.
- **Push** — a foreground service holding ntfy's JSON stream, because the whole
  point is alerts arriving with the app closed and nothing tied to the activity
  survives that. It costs a permanent low-priority notification, which is the
  honest price of holding a socket open. No wake lock: under Doze the connection
  can stall and messages arrive when the phone next wakes, which is the trade
  every non-FCM push app makes. The topic and address are validated in
  `MainActivity` before they are stored — the bridge is reachable from any page
  the WebView loads — and nothing is stored at all until the notification
  permission is actually granted, or a denied prompt would leave `BootReceiver`
  starting a service that can never post.

---

## Never break these

- No credentials are stored by the app; sign-in happens on the server's own page.
- The WebView origin allowlist stays limited to configured servers.
- TLS errors are never silently accepted.
- Notification text is published by whoever knows the topic, so it is displayed
  and nothing more: tapping opens the app, and there are no actions or deep links.
- `GET /api/v1/notifications` must stay `no-store`. The phone resolves a
  content-free push against it, so a cached copy is not a stale screen — it is an
  alert that never appears. A CDN in front of a self-hosted server is a normal
  deployment, and one was observed serving that API with `Age: 2916`; the app
  cache-busts the URL for the same reason.
- The app must keep working against a **v1.7 server** — it may not assume any
  v2.0 endpoint exists.
