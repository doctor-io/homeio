# Contributing

This file is the canonical contributor guide. The root `CONTRIBUTING.md` points here to avoid divergent instructions.

## Before You Start

Thank you for helping Homeio! Every contribution is welcome: code, ideas, bug reports, docs. These few steps are here so your time goes to the right place:

- **A bug fix?** Go ahead and open a pull request.
- **A new feature?** Open an issue first, even a short one. Someone may already be working on it, and we can shape it together before you write any code.
- **Something people will see** (a screen, a dialog, a button)? Add a mockup or a quick sketch to the issue, for a computer and a phone. It doesn't need to be polished. Once we agree on it, you can start coding.
- **Several ideas?** Start with the one that matters most to you. Small pull requests that do one thing are reviewed faster.

Not sure about something? Ask in the issue, we're happy to help.

## Working With An AI Coding Agent

Contributions made with an AI agent (Codex, Claude Code, Cursor, Copilot and others) are welcome, and reviewed like any other. Many agents read [AGENTS.md](../AGENTS.md) by themselves, which has the short version. If yours doesn't, ask it to read this page before it starts.

If you are the agent, follow these rules:

**Before writing code**

1. Work from the latest `develop`, never from `main`. `develop` already has changes and migrations that `main` doesn't.
2. Search the open and closed issues and pull requests for the same subject. If someone is on it, stop and tell the person you work for.
3. A new feature needs an issue where a maintainer agreed to it. No issue yet? Draft one for the person to post, and stop there.
4. Anything people will see (a screen, a tab, a row, a button) needs a mockup agreed in that issue. Don't invent the interface: ask for the mockup, then follow it.
5. Ask what problem the person really has, and write it in the issue and in the pull request. The problem helps us more than the solution.

**While writing it**

6. Do one thing per pull request, with the smallest change that solves it. No unrelated refactoring, no new dependency without asking.
7. Read the code you change and everything that calls it. Reuse what exists, and follow [conventions.md](./conventions.md).
8. A bug fix comes with a test that fails without the fix.
9. Create migrations with `npm run db:generate`, never by hand, and run it again if `develop` gained a migration meanwhile. Each file must be safe to run twice.
10. Never put a password, key, token, `.env` file or personal data in code, logs, tests or screenshots.

**Before opening the pull request**

11. Run `npm run lint`, `npm run test` and `npm run build`. Don't skip the commit hooks with `--no-verify`.
12. Open one feature pull request at a time, against `develop`, and wait for its review before opening the next.
13. Say what you tested and how, and what you did **not** test: a real server, a phone, Docker, another processor. Never report a check you didn't run.
14. Found a security problem? Don't open an issue or a pull request. Follow [SECURITY.md](../SECURITY.md).

The person you work for reads the change before it is sent, and answers the review.

## Local Development Setup

Requirements:

- Node.js 22.x
- npm
- PostgreSQL
- Docker for Docker/App Store integration testing
- Linux with NetworkManager/D-Bus only if working on network or USB host features

```bash
npm install
cp .env.example .env.local
createdb home_server
npm run db:init
npm run dev
```

Open `http://localhost:3000`. The app routes to `/register` if no users exist.

For Docker-based local setup, `docker-compose.yml` runs Homeio plus PostgreSQL and mounts the Docker socket.

## Environment

Add server env vars to `lib/server/env.ts` and `.env.example`. Feature code should use `serverEnv`, not direct `process.env`.

Important env vars include:

- `DATABASE_URL`
- `PG_MAX_CONNECTIONS`
- `AUTH_SESSION_SECRET`
- `AUTH_SESSION_HOURS`
- `LOG_LEVEL`
- `LOG_TO_FILE`
- `STORE_STACKS_ROOT`
- `STORE_APP_DATA_ROOT`
- `STORE_MAX_CONCURRENT_OPERATIONS`
- `FILES_ROOT`
- `DOCKER_SOCKET_PATH`
- `DBUS_HELPER_SOCKET_PATH`
- `TERMINAL_WS_REQUIRE_AUTH`
- `HOMEIO_TELEMETRY`
- `HOMEIO_TELEMETRY_URL`
- `DEMO_MODE`

## D-Bus Helper

Network and USB host features depend on `services/dbus-helper/`. It is plain ESM JavaScript and talks to NetworkManager/udisks2 over D-Bus. Do not change it as part of a main-app-only task without running its tests and verifying the sidecar separately.

## Workflow

Branches:

- `develop`: where new work goes. Start your branch from it, and open your pull request against it
- `main`: stable. A merge here publishes a release, so please don't target it
- `feature/<name>`: new features
- `fix/<name>`: bug fixes

Commits use conventional prefixes:

```text
feat: add Google Drive integration
fix: prevent EventSource reconnect loop after log.end
refactor: extract surface tokens to lib/ui/surface-tokens
docs: update roadmap for v1.5
```

Before opening a PR:

```bash
npm run lint
npm run build
npm run test
```

If touching the schema:

```bash
npm run db:generate
npm run db:migrate
```

Use `npm run db:init` for local initialization with care; it drops Drizzle migration history before rerunning migrations.

## Add A Feature Module

Read [conventions.md](./conventions.md). In short:

1. Put client UI in `modules/<feature>/`.
2. Put server code in `lib/server/modules/<feature>/`.
3. Put shared contracts in `lib/shared/contracts/`.
4. Put query keys in `lib/shared/query-keys.ts`.
5. Add API routes under `app/api/v1/<feature>/`.
6. Add tests beside changed code.
7. Document the module under `doc/modules/`.

## Design System

Homeio uses shadcn/ui on Radix primitives plus Homeio surface tokens. Prefer tokens in `lib/ui/surface-tokens.ts`:

| Token | Use |
|---|---|
| `PANEL_SHELL` | Outer panel or window content shell |
| `PANEL_INSET` | Inner section |
| `BADGE_SURFACE` | Badge/chip |
| `MENU_SHELL` | Popovers and menus |

Use `cn()` from `@/lib/utils`.

## PR Checklist

- The pull request targets `develop`.
- UI changes follow the mockup agreed in the issue, and include screenshots on a computer and a phone, in light and dark.
- Code follows [conventions.md](./conventions.md).
- Protected `/api/v1/**` routes call `requireApiSession()`.
- New APIs have contracts in `lib/shared/contracts/`.
- New query keys are in `lib/shared/query-keys.ts`.
- Server files under `lib/server/` import `"server-only"`.
- Tests cover service logic, route validation, and critical UI behavior.
- `npm run lint`, `npm run test`, and relevant build/db commands were run.
- Docs were updated when public routes, modules, env vars, or schemas changed.
