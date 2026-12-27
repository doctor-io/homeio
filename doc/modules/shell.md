# Desktop Shell And Terminal UI

## Purpose

The shell renders Homeio as a desktop-style UI with a taskbar, a launcher with search, windows, a lock screen, reboot/update overlays, and terminal window.

## Locations

- Server-side terminal WebSocket: `lib/server/modules/terminal/websocket-server.ts`
- Server-side terminal command endpoint: `lib/server/modules/terminal/service.ts`
- Client-side: `modules/shell/`
- Shared UI: `components/providers/`, `lib/ui/surface-tokens.ts`

## Key Files

| File | Role |
|---|---|
| `modules/shell/components/desktop-shell.tsx` | Main shell and window wiring |
| `modules/shell/app-catalog.ts` | Built-in app definitions |
| `modules/shell/components/taskbar.tsx` | Taskbar |
| `modules/shell/components/window.tsx` | Window component |
| `modules/shell/components/launcher.tsx` | Launcher and its search |
| `modules/shell/components/sign-in-screen.tsx` | Sign-in, registration and lock screen |
| `modules/shell/components/terminal.tsx` | Terminal window: xterm.js on the `/api/terminal` PTY, falls back to the command terminal |
| `modules/shell/components/command-terminal.tsx` | Command terminal (allowlisted one-off commands) |
| `lib/server/modules/terminal/websocket-server.ts` | `/api/terminal` WebSocket PTY |
| `lib/server/modules/terminal/service.ts` | Allowlisted command execution endpoint |
| `lib/server/modules/terminal/availability.ts` | Whether the PTY loaded in this process |

## Public API

- Components: `DesktopShell`, `Taskbar`, `Launcher`, `Window`, `Terminal`, `CommandTerminal`, `SignInScreen`
- Hooks: `useDesktopAppearance()`, `useRebootRecovery()`, `useResolvedWallpaper()`, `useTerminalCommand()`, `useTerminalStatus()`
- Server: `initializeWebSocketServer()`, `executeTerminalCommand()`

## Contracts

- `lib/shared/contracts/terminal.ts`

## Database Tables

Shell state is mostly localStorage-backed through `lib/desktop/`. Terminal has no table.

## API Routes Owned

- WebSocket `/api/terminal` handled in `server.ts` upgrade path
- `POST /api/v1/terminal/execute`
- `GET /api/v1/terminal/status` (whether the PTY terminal is available)

## Known Issues

- `modules/shell/components/desktop-shell.tsx` is over 700 lines and owns too many concerns.
- Window state is spread across multiple `useState` arrays.
- The WebSocket terminal is a full PTY shell (a login shell as the server's user, root on a direct install); the command allowlist applies only to `POST /api/v1/terminal/execute`, which the window uses only where node-pty cannot load (the Alpine Docker image) or in demo mode.
- The WebSocket handshake is refused unless its `Origin` matches `Host` / `X-Forwarded-Host`.
- `WEBSOCKET_ENABLED` exists in the env schema but the terminal WebSocket does not read it.

## How To Extend

To add a new desktop window:

1. Add the feature component under `modules/<feature>/`.
2. Add the app to `modules/shell/app-catalog.ts`.
3. Wire window state/rendering in `modules/shell/components/desktop-shell.tsx`.
4. Add launcher actions in `modules/shell/components/launcher.tsx` if needed.
5. Keep shell changes minimal; flag refactor risk if extending `desktop-shell.tsx` substantially.
