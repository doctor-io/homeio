# Security

## Threat Model

Homeio is designed for a trusted LAN or a protected reverse-proxy deployment. It manages high-privilege host surfaces: Docker, files under `FILES_ROOT`, D-Bus network/power/storage actions, and terminal access. It is not currently hardened as an internet-facing multi-user service.

Defended:

- Session cookie tampering through HMAC-SHA256 signatures.
- Password disclosure through scrypt password hashing.
- Password guessing through login rate limits and optional two-factor codes (TOTP).
- Requests sent by another website through an origin check in `proxy.ts` and on the terminal WebSocket.
- A stolen or forgotten session wiping the machine: destructive actions ask for the password again.
- File traversal outside `FILES_ROOT` through `resolvePathWithinFilesRoot()`.
- Large upload traversal in the Go upload sidecar through its own `FILES_ROOT` path jail and session-cookie HMAC validation.
- PTY environment leakage through a terminal env allowlist.

Not fully defended:

- Exposure of Docker socket capabilities.
- A second app process: rate limits and password confirmations live in memory. Homeio runs one.

## Auth Mechanism

`lib/server/modules/auth/session-token.ts` signs `{sessionId}.{expiresAtEpochSeconds}` with HMAC-SHA256 using `AUTH_SESSION_SECRET`. The token is stored in the `homeio_session` cookie from `lib/server/modules/auth/cookies.ts` with `httpOnly` and `sameSite: lax`; the `Secure` flag depends on HTTPS request context.

Passwords are hashed in `lib/server/modules/auth/password.ts` using Node `crypto.scrypt` with a random salt. scrypt is a valid KDF, but argon2 is more common for new web password storage. The custom session format is simpler than JWT/PASETO and avoids token claims, but it is non-standard and relies on a strong `AUTH_SESSION_SECRET`.

`app/api/auth/login/route.ts` uses the in-memory limiter in `lib/server/modules/auth/rate-limit.ts`. Sign-in is refused for 15 minutes after 5 failures for the same username and client address, or 10 for the same username from any address. The address is resolved once per request by `server.ts` (`lib/server/modules/auth/client-ip.ts`), which overwrites whatever the client sent. A successful login clears the counters. Limited requests return `429` with `{ "error": "Too many login attempts" }`. With two-factor sign-in, an account also gets 10 code attempts per 15 minutes; signing in clears the count.

`lib/server/env.ts` rejects unsafe production `AUTH_SESSION_SECRET` values at runtime. In production, known defaults (`dev-session-secret-change-me`, `change-me-to-a-random-32-char-secret`) and secrets shorter than 32 characters fail startup, except during the Next production build phase where runtime secrets may not be present.

## Route Protection

Three layers, each with its own job:

1. `proxy.ts` runs before every page and route. It refuses changes requested from another site, and requests without a session cookie whose signature and expiry are valid, except on a short list of public routes.
2. `requireApiSession()` in `lib/server/modules/auth/api.ts` checks in the database that the session still exists and is not locked. Every `/api/v1/**` route must call it; `app/api/v1/__tests__/auth-architecture.test.ts` fails when one does not.
3. `requireElevatedSession()` also asks for the password again, for 5 minutes. It guards wiping or formatting a disk, deleting a partition, factory reset, restoring a backup, uninstalling an app, changing the server's address and making an AI assistant key.

Routes for people without a session check their own permission: share links under `/api/public/` hold a token, and `/api/mcp` takes an AI assistant key.

## Path Jailing

`lib/server/modules/files/path-resolver.ts` exports `resolvePathWithinFilesRoot()`. File operations should pass all user-provided paths through this resolver before touching the filesystem. The file manager service maps `FilesPathError` to `FileServiceError`.

## Docker Socket Risk

`docker-compose.yml` mounts `/var/run/docker.sock`. Access to the Docker socket is effectively host-root equivalent in many deployments. Any route or bug that can trigger arbitrary Docker commands is high severity.

## D-Bus Privilege Model

Network and USB features use `services/dbus-helper/` over `DBUS_HELPER_SOCKET_PATH`. The sidecar talks to NetworkManager and udisks2 through D-Bus. It is a separate privilege boundary and must be tested separately when changed.

## Upload Sidecar

Bare-metal installs build `services/upload-server/main.go` and run it through systemd on `UPLOAD_SERVER_ADDR`, defaulting to `/run/home-server/upload.sock`. The sidecar validates the `homeio_session` cookie using `AUTH_SESSION_SECRET`, rejects unsafe filenames and paths, writes only under `FILES_ROOT`, and exposes a simple `/health` endpoint. The socket is chmod `0666` so the app process can reach it; do not expose a TCP `UPLOAD_SERVER_ADDR` outside a trusted local boundary.

## Google OAuth Secrets

Settings → Integrations stores Google OAuth client credentials in the singleton `settings` row. The client secret is encrypted with the existing file-secret encryption helper; the public settings API returns only client ID, redirect URI, and `hasSecret`. Connected Google Drive account access and refresh tokens are stored encrypted in `files_google_drive_tokens`.

## Accepted Risks

| Risk | Why it is there |
|---|---|
| The Docker socket is mounted | Homeio manages containers. Taking over the app can mean taking over the host |
| The terminal is a full shell | It is the product. Only a signed-in owner reaches it, unless `TERMINAL_WS_REQUIRE_AUTH` is turned off: leave it on |
| Disk, power and factory reset routes are destructive | One trusted owner; the irreversible ones ask for the password again |
| Local users of the host can reach the upload sidecar's socket | It still checks the session cookie and stays inside `FILES_ROOT` |

Found something else? Report it privately, as [SECURITY.md](../SECURITY.md) explains.
