# Scheduled Tasks

## Purpose

Scheduled tasks run recurring jobs such as shell commands, app restarts, backups, and image pulls. Task definitions and execution history are stored in PostgreSQL.

## Locations

- Server-side: `lib/server/modules/scheduled-tasks/`
- Client-side: `modules/settings/components/sections/tasks-section.tsx`, `modules/settings/hooks/useScheduledTasks.ts`
- Routes: `app/api/v1/scheduled-tasks/`

## Key Files

| File | Role |
|---|---|
| `lib/server/modules/scheduled-tasks/service.ts` | CRUD and manual run functions |
| `lib/shared/cron.ts` | Cron expression next-run calculation |
| `lib/server/modules/scheduled-tasks/runner.ts` | Runner loop entry |
| `modules/settings/hooks/useScheduledTasks.ts` | Client hook |
| `modules/settings/components/sections/tasks-section.tsx` | Settings UI |

## Public API

- `listScheduledTasks()`
- `getScheduledTask()`
- `createScheduledTask()`
- `updateScheduledTask()`
- `deleteScheduledTask()`
- `getDueTasks()`
- `runScheduledTask()`
- `nextCronRun()`
- `startScheduledTaskRunner()`

## Contracts

- `lib/shared/contracts/scheduled-tasks.ts`

## Database Tables

- `scheduled_tasks`
- `scheduled_task_executions`

## API Routes Owned

- `GET /api/v1/scheduled-tasks`
- `POST /api/v1/scheduled-tasks`
- `GET /api/v1/scheduled-tasks/[taskId]`
- `PATCH /api/v1/scheduled-tasks/[taskId]`
- `DELETE /api/v1/scheduled-tasks/[taskId]`
- `POST /api/v1/scheduled-tasks/[taskId]/run`

## Known Issues

- Task execution is in-process, not a separate worker service.
- Routes in this module call `requireApiSession()`.

## How To Extend

To add a new task type:

1. Add the type and Zod schema in `lib/shared/contracts/scheduled-tasks.ts`.
2. Add execution behavior in `lib/server/modules/scheduled-tasks/service.ts`.
3. Update validation and labels in `modules/settings/components/sections/tasks-section.tsx`.
4. Add tests for cron calculation, service execution, and route validation.
