# System

## Purpose

The system module exposes metrics, Docker info/stats, server info, updates, backups, power controls, disk management, thermal warnings, weather widgets, and status bar data.

For native installations, **Settings → Updates → Update channel** saves a server-wide preference. **Stable** follows the latest stable GitHub Release. **Beta** also considers published GitHub pre-releases, using SemVer precedence to select the newest available version. Publish a pre-release with a tag such as `v2.1.0-beta.1` and the GitHub pre-release flag. Switching back to Stable waits for a newer stable version. Docker follows its image tag, and an explicit `HOMEIO_REPO_BRANCH` takes precedence over the release channel.

To run the update channel integration test, set `HOMEIO_INTEGRATION_DATABASE_URL` to a disposable empty PostgreSQL database and run `npm run test:integration:updates`. The test applies the migrations, signs in, saves the channel, and exercises the update routes with fixture releases and a simulated systemd launcher.

### Storage space analyzer

In **Settings → Storage → Space by folder**, a signed-in administrator can start a read-only scan of the configured managed data root (Linux local filesystems only). Select a folder to analyze its immediate children, or use the breadcrumb to go back. The totals measure allocated blocks, not apparent file lengths or overall disk utilization. Hard-linked blocks are counted once within each scan, attributed to the first encountered entry; folder metadata is included in its parent. The 100 largest child folders are shown; remaining folders and files in the selected directory are aggregated separately.

No file contents are opened, and no files are deleted or relocated. Symlinks, nested mounts (including bind mounts), shared/network views and unsupported filesystems are excluded. Unreadable or changed entries are skipped. Results are a best-effort snapshot: scans stop at 200,000 entries, 32 levels of depth or 30 seconds, checked between filesystem operations (an OS call may take longer). Explicit cancellation also takes effect between calls. Partial results are labelled accordingly. Only one scan runs per Homeio process, the result is limited to the initiating authenticated session and expires after five minutes. Demo mode does not permit scans.

**Monitor → Boot history** reads up to 30 retained boot sessions from the local systemd journal using a bounded, read-only command. Current uptime and estimated boot time are separate from the journal records; the current session is matched using the kernel boot ID, which is never returned. First/last recorded activity and observed span are not exact boot/shutdown times or downtime. Missing, inaccessible, or partial records are shown explicitly. Demo, Docker and non-Linux installations report unavailable without querying the host. No journal configuration, elevated privileges, database migration or background polling is added.

## Locations

- Server-side: `lib/server/modules/system/`, plus Docker/network modules for some data
- Client-side: `modules/system/`, settings sections under `modules/settings/`
- Routes: `app/api/v1/system/`, `app/api/v1/docker/`, `app/api/v1/logs`

## Key Files

| File | Role |
|---|---|
| `lib/server/modules/system/service.ts` | Metrics snapshot collection |
| `lib/server/modules/system/info-service.ts` | Server info |
| `lib/server/modules/system/update-service.ts` | Update status/apply |
| `lib/server/modules/system/backup-service.ts` | Backup settings/list/run |
| `lib/server/modules/system/power-service.ts` | Shutdown/reboot/factory reset |
| `lib/server/modules/system/disk-service.ts` | Disk and partition operations |
| `modules/system/hooks/useSystemSse.ts` | Metrics SSE client |
| `modules/system/components/monitor.tsx` | System monitor UI |
| `modules/system/components/disk-manager.tsx` | Disk manager UI |
| `modules/settings/components/sections/general-section.tsx` | Server info settings view |

## Monitor: system services

Monitor → Services inspects loaded local systemd service units (up to 2,000 literal names), with state and startup policy, detail and up to 50 retained journal entries on demand. Counts cover the returned records; missing startup state, journal history or unsupported hosts are labelled rather than inferred. Demo, containers and non-Linux hosts do not run service commands.

Inspection is read-only by default. A native host operator can set `HOMEIO_MANAGED_SYSTEM_SERVICES=cups.service,example-sync.service` in the Homeio server environment and restart Homeio to opt in exact units. Only start, stop and restart for canonical, loaded units in a permitted current state are supported; common infrastructure services and protected aliases remain read-only. Review unit dependencies and impact before opting in: systemd may propagate jobs, and the denylist is not a complete dependency safety analysis. No enable/disable, unit editing, privilege escalation helper or sudoers change is added. The server uses its existing OS permissions; mutations require an elevated Homeio session and confirmation. Do not expose or share journal entries containing sensitive information.

## Public API

- `getSystemMetricsSnapshot()`
- `getSystemUpdateStatus()`, `scheduleSystemUpdate()`
- `getSystemBackupsSnapshot()`, `runSystemBackupNow()`
- `scheduleSystemReboot()`, `scheduleSystemShutdown()`, `scheduleFactoryReset()`
- `getServerInfo()`
- `listDisks()`, `formatPartition()`, `mountPartition()`, `unmountPartition()`, `createPartition()`, `deletePartition()`, `wipeDisk()`
- Client hooks: `useSystemMetrics()`, `useSystemSse()`, `useDockerInfo()`, `useDockerStats()`, `useDisks()`, `useServerInfo()`

## Contracts

- `lib/shared/contracts/system.ts`
- `lib/shared/contracts/disks.ts`
- `lib/shared/contracts/server-info.ts`
- `lib/shared/contracts/weather.ts`

## Database Tables

- `settings` for appearance and system preferences, including the update channel
- Backup metadata is file-backed through the backup service, not a dedicated table in `schema.ts`.

## API Routes Owned

- `GET /api/v1/system/metrics`
- `GET /api/v1/system/boot-history`
- `GET /api/v1/system/stream`
- `GET /api/v1/system/info`
- `GET/PUT /api/v1/system/preferences`
- `GET/PUT /api/v1/system/security`
- `GET /api/v1/system/updates`
- `GET/PUT /api/v1/system/updates/channel`
- `POST /api/v1/system/updates/check`
- `POST /api/v1/system/updates/apply`
- `GET/POST/PUT /api/v1/system/backups*`
- `GET/POST /api/v1/system/power/*`
- `GET/POST /api/v1/system/disks*`
- `GET/POST/DELETE /api/v1/system/storage-analysis` (session-scoped status, start and cancel)
- `GET /api/v1/logs`

## Known Issues

- `app/api/v1/system/stream/route.ts` authenticates before opening the SSE stream.
- The desktop also gets network and notification events from it (`lib/desktop/system-stream.ts`): one connection per visible tab, because HTTP/1.1 allows six per host.
- Some metrics cache TTL constants are hardcoded in `lib/server/modules/system/service.ts`.
- Server info reads Linux host files and command output where available; fields can be null on unsupported hosts or containers.
- `modules/system/components/disk-manager.tsx` is over 500 lines.
- Power and disk routes are high-risk because they perform destructive host actions.

## How To Extend

To add a system setting:

1. Add contract fields in `lib/shared/contracts/system.ts`.
2. Add persistence/default logic in `lib/server/modules/system/preferences-service.ts` or the relevant service.
3. Add or update a route under `app/api/v1/system/`.
4. Add request helpers in `modules/settings/hooks/backend/api.ts`.
5. Add its state to the matching hook in `modules/settings/hooks/backend/`.
6. Add UI in the relevant section under `modules/settings/components/sections/`.
7. Add tests for service, route, and save-policy helpers.

### Individual app cold backups

Settings → Backup and restore → Individual app backups supports native Linux
installations with an explicitly stopped, managed app whose declared and
actual containers use only isolated local bind mounts within its own AppData
folder. The archive contains its docker-compose.yml, .env and managed AppData
folder. This does not stop or start containers and refuses unsupported or
shared running-container mounts, missing containers, and nested mounts. Keep
other processes from writing the app's files during the backup. Symlinks
are not followed. External databases, user files, image layers and host
configuration are not covered; no guarantee of database restoreability.

Archives are separately stored under Backups/homeio/app-backups/<appId>/,
with private permissions. Gzip integrity is checked before publication. These
are manual backups; full backup scheduling, retention, off-site copy and
restore remain unchanged. Manage old app archives yourself. Downloaded
archives can contain secrets. Automated individual restore is not provided.
