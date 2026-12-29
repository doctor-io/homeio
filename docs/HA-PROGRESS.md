# Native Homeio HA — development checkpoint

Issue: doctor-io/homeio#139
Branch: feature/native-ha-cluster (fork ALBINPRAVEEN/homeio)
Base: upstream develop, 46a35440071f504d2a22a7a691eb479f648952d1

## Status
Phase 0 started; branch created. No runtime code, production servers, main/develop branches or upstream PR changed. Baseline audit and tests must pass their gate before Phase 1. **Paused before feature coding pending maintainer agreement and desktop/mobile mockup approval under AGENTS.md and doc/contributing.md.** Issue #139 exists; maintainer expressed interest, not explicit permission to implement. Initial issue/PR search for failover found the proposal and an unrelated power-loss PR.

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
Repository instructions read (AGENTS.md, doc/contributing.md, doc/conventions.md). Actual stack is TypeScript/Next.js/PostgreSQL/Drizzle/Docker with Node 22, Vitest, ESLint and npm build, not Go. Use existing server modules, shared contracts, role checks, logger, design tokens and generated migrations. No new dependency without agreement. Contributions target develop, one feature PR at a time, no PR before user review and lint/test/build. Current shell reports Node 24; PostgreSQL CLI and Docker not found on PATH. No tests run. GitHub HTTPS works with the environment's provided CA bundle; initial git attempt failed due to certificate configuration. Next: obtain maintainer agreement to a small first deliverable (pairing/readiness/manual promotion roadmap, with desktop/mobile sketch); then establish Node 22 and isolated test dependencies, audit and baseline. Recheck upstream develop before implementation. Never test against real user data.
