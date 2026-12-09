# System

## Purpose

The system module exposes metrics, Docker info/stats, server info, updates, backups, power controls, disk management, thermal warnings, weather widgets, and status bar data.

For native installations, **Settings → Updates → Update channel** saves a server-wide preference. **Stable** follows the latest stable GitHub Release. **Beta** also considers published GitHub pre-releases, using SemVer precedence to select the newest available version. Publish a pre-release with a tag such as `v1.12.0-beta.1` and the GitHub pre-release flag. Switching back to Stable waits for a newer stable version. Docker follows its image tag, and an explicit `HOMEIO_REPO_BRANCH` takes precedence over the release channel.

To run the update channel integration test, set `HOMEIO_INTEGRATION_DATABASE_URL` to a disposable empty PostgreSQL database and run `npm run test:integration:updates`. The test applies the migrations, signs in, saves the channel, and exercises the update routes with fixture releases and a simulated systemd launcher.

### Disk health alerts

`startDiskHealthAlerts()` (called from `instrumentation.ts`) reads SMART through `getSystemMetricsSnapshot()` one minute after boot and then every 10 minutes. It creates a notification when a disk starts failing SMART (`error`), runs over its rated temperature (`warning`: 55 °C for spinning disks, 70 °C for SSD/NVMe, with 5 °C of hysteresis) or recovers (`success`). A problem still present is reported again once a day. An unreadable sample keeps the previous state, and a notification that could not be sent is retried on the next check. State is in memory, so a restart may repeat an alert once.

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
| `lib/server/modules/system/disk-health-rules.ts` | Pure rules for SMART/temperature alerts (thresholds, de-duplication) |
| `lib/server/modules/system/disk-health-alerts.ts` | Background check started from `instrumentation.ts` every 10 minutes |
| `modules/system/hooks/useSystemSse.ts` | Metrics SSE client |
| `modules/system/components/monitor.tsx` | System monitor UI |
| `modules/system/components/disk-manager.tsx` | Disk manager UI |
| `modules/settings/components/panel/sections/server-info-section.tsx` | Server info settings view |

## Public API

- `getSystemMetricsSnapshot()`
- `getSystemUpdateStatus()`, `scheduleSystemUpdate()`
- `getSystemBackupsSnapshot()`, `runSystemBackupNow()`
- `scheduleSystemReboot()`, `scheduleSystemShutdown()`, `scheduleFactoryReset()`
- `getServerInfo()`
- `startDiskHealthAlerts()`, `checkDiskHealth()`, `evaluateDiskHealth()`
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
- `GET /api/v1/logs`

## Known Issues

- `app/api/v1/system/stream/route.ts` authenticates before opening the SSE stream.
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
5. Add controller state in `modules/settings/components/panel/controllers.ts`.
6. Add UI in the relevant settings section.
7. Add tests for service, route, and save-policy helpers.
