# Native Homeio HA — development checkpoint

Issue: doctor-io/homeio#139
Branch: feature/native-ha-cluster (fork ALBINPRAVEEN/homeio)
Base: upstream develop, 46a35440071f504d2a22a7a691eb479f648952d1

## Status
Phase 0 repository baseline checked; branch created. No runtime code, production servers, main/develop branches or upstream PR changed. Baseline lint/build passed, full tests had one transient FFmpeg timeout, isolated rerun passed. Runtime performance/real-host benchmarks pending for integration gate. **Phase 0 resumed:** contributor reports maintainer privately authorized a working prototype. Capture public agreement and desktop/mobile mockup approval before UI work/upstream PR per AGENTS.md and doc/contributing.md. Initial issue/PR search for failover found the proposal and an unrelated power-loss PR.

## Scope
Opt-in native manual active/passive HA, 2+ nodes, one authoritative writer. Preserve original registration; optional post-registration single-node/join step and settings-based create/join/leave. Homeio invitation, pinned trust and per-node mTLS; LAN preferred, existing Tailscale or private VPN fallback. Provisional enrollment, comprehensive compatibility scan and approval before data transfer. Check actual selected data and per-mount capacity/headroom, map paths, preserve unrelated data. Stop protected apps/ingress on standby; independent management and local identity. Database-aware consistent checkpoints, incremental resumable file transfer, explicit unsupported workloads. Manual switchover with durable demotion/isolation and final checkpoint; unreachable primary requires genuine fencing or independently verified isolation preventing restart. No automatic promotion/failback. Preserve divergent data. Reverse sync before failback. Role-controlled app tunnel, shared services, scheduled jobs and APIs; no copying node identities. Logs, diagnostics, alerts, capacity forecasts and lightweight resource limits; separate backups remain required.

## Ordered gates
0. Source audit and baseline tests/benchmarks
1. Persistent cluster identity, membership/state and operation journal (disabled by default)
2. Secure enrollment, credentials, revocation
3. Private network paths, re-connect/retry limits
4. Preflight, per-mount mapping/capacity, conflict review
5. Bounded structured event logs and diagnostics
6. Resource controls and cancellation
7. Explicit shared/local/cluster Homeio state classification and replication
8. Verified incremental files and atomic checkpoints
9. Tested DB adapters and application consistency groups
10. Workload lifecycle, exact image compatibility and boot guards
11. Role-controlled ingress and shared services
12. Crash-safe manual promotion
13. Controlled failback, divergent data preservation, node removal
14. Continuous monitoring, forecast and notifications
15. Native dashboard/onboarding workflows and access guards
16. Multi-node, failure injection, security, regression and resource benchmarks
17. Documentation, supported matrix and final review

At each step: smallest practical changes, targeted tests, review, commit, push; record exact commands/results and known blockers. Do not mark a gate complete based on code inspection alone. Run full suites at meaningful milestones and before release. Resume by reading this file and Git history; inspect any interrupted operation before rerunning. No force-push, no deployments or PR until reviewed. Minimize context/tool output and reuse code without skipping necessary checks. Resource objectives (not measured): negligible disabled overhead, idle HA CPU ~<1%, added idle RAM ~50 MB, bounded logs ~100 MB/node, no mandatory extra containers. Benchmark and revise as appropriate.

## Next action
Repository instructions read (AGENTS.md, doc/contributing.md, doc/conventions.md). Actual stack is TypeScript/Next.js/PostgreSQL/Drizzle/Docker with Node 22, Vitest, ESLint and npm build, not Go. Use existing server modules, shared contracts, role checks, logger, design tokens and generated migrations. No new dependency without agreement. Contributions target develop, one feature PR at a time, no PR before user review and lint/test/build. Local branch cloned and synchronized, upstream develop SHA reconfirmed unchanged. Node 22.24.0 obtained through npm exec (host default Node 24); npm ci succeeded (803 packages, ~3m), using Node 22.24.0; baseline test and lint launched, results pending. PostgreSQL CLI and Docker absent from PATH. Git HTTPS works with environment-provided CA bundle. Next: implement isolated cluster identity/role state and durable persistence with tests, leaving all existing production paths untouched until role enforcement is ready. Recheck upstream develop before implementation. Never test against real user data.


## Phase 0 initial audit (2026-12-29)
- Startup entry points: server.ts and instrumentation.ts. The latter independently starts compose repair, TOTP recovery, share restore, backup scheduler, tasks, app updates/health, photo workers, certificate renewal, VPN, store, telemetry/metrics. Each shared writer needs an explicit role guard; preserve node-local monitoring/network controls. Docker restart policies are separate from Node startup and require host-level guard design.
- Matrix: lib/server/db/schema.ts has app definitions/operations, users/sessions/sign-in, settings, local/network shares, file history, scheduled tasks, MCP, photos and embeddings. Classify table/field ownership; settings mixes node-local and shared values. Do not replicate sessions, pairing codes, node identity, job execution state indiscriminately. TOTP keys are derived from session secret or explicit key; re-encrypt securely rather than clone session signing secrets. Existing restored-two-factor is not a replication mechanism.
- Reuse existing modules: integrations/{cloudflare-tunnel-service,cloudflare-tunnel-config,tailscale-status,tailscale-config}; auth pairing-service (existing device enrollment is NOT cluster trust), auth api; onboarding; system backup-service; files path resolver, disk-room, storage and app stack/operations. Handle external databases, shares, MCP write tools, file manager, background jobs, Docker auto-start and Cloudflare independently. Do not run restore script against live nodes.
- Need real host-level fencing for unreachable-primary promotion; signed planned handoff and crash-safe ownership journal initially. Fail closed on missing mount, stale ownership or uncertain isolation. No arbitrary force-promote button.

- Baseline commands: `npm run test -- --maxWorkers=2 --reporter=dot` and `npm run lint` under Node 22. Local logs: `/tmp/homeio-ha-baseline-test.log`, `/tmp/homeio-ha-baseline-lint.log`. No results yet; if interrupted, inspect both logs before rerun. No app runtime code changed.

- Baseline lint completed: exit 0, 0 errors, 221 existing warnings. Runtime source unchanged. Baseline tests still running. Do not refactor unrelated warnings as part of HA.

- Baseline `npm run build` completed exit 0 with Node 22.24.0, NEXT_TELEMETRY_DISABLED=1 and 4096 MiB Node heap limit. Next production compile, page generation, TypeScript validation and server build all succeeded. Test run still pending. No runtime code changed.

- Full baseline test run exited 1: 408/409 test files passed, 2386/2387 tests passed, one failure in `lib/server/platform/__tests__/light-video.test.ts` (15s FFmpeg conversion timeout; build was running concurrently). Duration 780.91s. Isolated rerun started without concurrent build, same 15s timeout. Log `/tmp/homeio-ha-baseline-retry.log`. No HA runtime code or test changed. Phase 0 gate pending rerun; physical host/Docker/PostgreSQL performance testing remains pending.

- Isolated FFmpeg rerun passed all 3 tests in 8.32s, same default 15s timeout, exit 0. Baseline acceptable to begin isolated foundation; do not claim a completely green simultaneous full suite. Re-run full tests independently before PR. Resource benchmarks and multi-host integration remain pending (Docker/PG missing from PATH).
