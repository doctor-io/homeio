# Native Homeio HA — development checkpoint

Issue: doctor-io/homeio#139
Branch: feature/native-ha-cluster (fork ALBINPRAVEEN/homeio)
Base: upstream develop, 46a35440071f504d2a22a7a691eb479f648952d1

> Chronological log: the "Status"/"Next action" sections below describe
> Phase 0. The current state is the latest checkpoint at the bottom of
> this file.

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

## Phase 1a — isolated state foundation
- Added `lib/server/modules/ha/state.ts` and `state-store.ts` with strict versioned node/cluster/operation metadata, unique identities, local CAS revisions, membership/generation validation, bounded host-local state, private permissions, atomic flushed writes and fail-closed interrupted lock behavior.
- No startup hook, API, database migration, workload change or automatic promotion. The trusted host-local storage path still needs installer integration, root/backup isolation and durable enrollment marker. Existing state is never regenerated when missing inside an initialized directory. Local revision checks do not constitute distributed fencing. Never activate the generic state CAS directly from HTTP.
- Targeted 12/12 tests passed (2 files), targeted ESLint passed, full TypeScript typecheck passed; commands under Node 22.24.0: `npm run test -- lib/server/modules/ha/__tests__ --maxWorkers=2 --reporter=dot`, `npx eslint lib/server/modules/ha`, `npm run typecheck`. No new dependencies.
- Remaining Phase 1 before pairing: review operation journal and legal transitions, durable enrollment/boot guard design and fault-injection tests (I/O interruption, directory loss, rollback, concurrent operations), integrate with supported native installation only behind feature opt-in; keep all unsafe actions inaccessible. Baseline resource measurements and real PostgreSQL/Docker host tests still pending.
- Resume from latest remote commit and this file. Do not rerun full baseline per small step; targeted tests plus type/lint; full regression/build at milestone. No upstream PR or production deployment.

## Phase 1b — manual handoff journal and cold-start policy
- Previous full pre-commit attempt (4 workers) exited 1: 2396/2399 tests passed, 3 unrelated asynchronous failures in apps/operations and storage-space-analyzer. Both suites reran serially under Node 22 and passed all 33 tests. No unrelated source changed. Normal hook remains mandatory; rerun without concurrent build at 2 workers.
- Added strict source-side local journal for prepared → isolated → checkpointed → committed. The old primary is quarantined when isolation is recorded, with no owner until the handoff is recorded. The journal binds source, target, operation ID, generation and checkpoint digest; local CAS rejects direct promotion/demotion, skipped/replayed stages, changed membership mid-operation, rollback, and ordinary detach from enrolled state. No receiving-side promotion is possible yet.
- Added pure startup policy: known standalone without enrollment evidence can proceed; corrupt/missing/mismatching or rolled-back state/marker blocks; standby, quarantined and interrupted-transfer state blocks; even a matching primary requires independent ownership verification. Recovery cannot rely on local generations alone if both host records were rolled back.
- Focused 21/21 tests passed (3 files), including durable source demotion and simulated state rollback; targeted ESLint passed without warnings; full TypeScript typecheck passed. No new dependencies, startup integration or runtime workload changes.
- Next: durable independently located enrollment marker storage and failure tests, then authenticated pairing. Real host bootstrap/boot guards and physical fencing must be integrated and proven before any enabled HA deployment. Full precommit to rerun at milestone, no hooks bypassed.

## Phase 1c — durable enrollment anchor
- Reused one bounded, private and atomic host-local record primitive for both cluster state and an independently located enrollment marker. Marker identifies node, cluster, revision and generation; marker advances via compare-and-swap and rejects rollback or identity changes. Existing directories with missing records are never implicitly repaired. Startup policy rejects mismatched state/marker after an interrupted write.
- Reject overlapping/relative state-marker paths and nested paths reached through symlinked parent aliases. Native installer must still provision and protect both trusted directories outside every backup/replication root, and persist HA-enabled evidence independently. A simultaneous whole-host rollback still requires external ownership verification and fencing.
- 27/27 focused HA tests passed (4 files), targeted ESLint passed without warnings, full typecheck passed under Node 22.24.0 in the prior session. No added dependencies or runtime activation.
- Next gate: normal full precommit check (2 workers, no concurrent build) and prepush build, then publish actual code commit to feature branch. If interrupted, recover latest cumulative Phase 1c patch, NOT both prior patches. Once verified, begin authenticated pairing foundations. No PR or production changes yet.

## Phase 1 — completed gate
- Normal precommit passed all 2,414 tests across 413 test files and lint-staged; normal prepush script completed production build, typecheck and server build under Node 22.24.0. Direct Git HTTPS push could not authenticate; published the identical verified tree through GitHub connector, fast-forward only, remote commit 968f78bd59a94e0f0c2c2c9191bcecff0466e238. Local checkout synchronized to that exact tree. No runtime activation.

## Phase 2a — secure invitation ledger
- Added isolated durable provisional enrollment with random 256-bit invitation tokens and challenge, SHA-256 token digest stored only, bounded <=10 minute expiry, versioned Ed25519 proof transcript bound to cluster, primary, generation, primary certificate pin and candidate identity/key. Single-use claim and cancellation are atomic via existing local record store; one outstanding or provisional enrollment at a time (sequential pairing supports additional nodes). No acceptance of membership, no workload role changes, no API or listener.
- 33/33 focused HA tests (5 files) passed, including 6 new pairing tests for restart/replay, invalid scope/signature/token, concurrent claim, expiry, backwards clock, stale cancellation and missing ledger. Targeted ESLint and full typecheck passed under Node 22.24.0. No added dependencies.
- Remaining Phase 2: certificate identity persistence and certificate-to-proof binding, real mTLS authorization, durable peer trust/revocation and interrupted provisional reconciliation, then bounded bootstrap route/private networking and explicit admin/preflight authorization. Existing primitive is not safe to expose on its own. Scope changes can intentionally block stale pending invitations; explicit authenticated recovery must reconcile them, not auto-admit. Integration must enforce live primary state, bind certificate identity, rate-limit and never persist or log token. Host-local records must be excluded from backups. No upstream PR or deployment.

## Phase 2b — local certificate identity
- Added explicit host-local Ed25519 private key and 365-day self-signed leaf certificate generation using the existing native OpenSSL dependency; fixed synthetic per-node DNS SAN, both TLS client/server EKUs, private record and no automatic key regeneration. Certificate must match the signed provisional peer key and node identity. OpenSSL key input uses a temporary 0600 file inside the locked 0700 identity directory, cleaned on normal exit; crash may leave it there, so recovery must reconcile under lock. Fixed actual OpenSSL stdin/socket incompatibility and self-signed non-CA check after failed tests; final focused 37/37 HA tests, targeted ESLint and full typecheck passed. No hardcoded credentials, no new dependency, no runtime endpoints.
- Certificate renewal/replacement, expiry alerts, durable trust and verified revocation, mutual TLS network tests and authorization remain. TLS SAN is an identity, not a DNS lookup destination. Never expose local private key to UI or logs. Native store provisioning/exclusion from backups remains mandatory.

## Phase 2c — real mutual TLS primitives
- Actual native Node TLS 1.3 peer client/server options pin explicit enrolled certificate(s), reject arbitrary system CA trust, require client certificate and hostname/pin checks, and check live allowlist against actual peer certificate per operation (including previously established sockets). No listener or endpoint in production; callers must still verify durable trust, membership, generation, role and private network policy on each operation. Refresh listening TLS context and close revoked sockets at runtime; never treat a TLS handshake as complete authorization.
- Real disposable localhost TLS integration verifies trusted peer, unknown client, missing client certificate, TLS 1.2 rejection, wrong hostname, wrong server certificate, invalid pin, duplicate/empty trust and revocation on an existing connection plus new connections. Final 38/38 focused HA tests (7 files), targeted ESLint and full typecheck passed. No new dependencies.
- Next: implement durable peer trust journal, authenticated provisional approval/rejection, revocation and credential lifecycle; bind to current cluster state and fail closed during inconsistent records. Then private bootstrap and transport gate; do not expose raw stores via HTTP. Phase 2 is not complete. No upstream PR, production activation, or multi-host validation yet.

## Phase 2d — atomic provisional approval and durable peer trust
- Combined invitation session, staged/active grants and retired-key tombstones in the same atomic local ledger (unreleased WIP schema). Approval consumes the exact pending proof and binds its certificate; it cannot race successfully with cancellation. Staged trust grants no operational access. Activation requires exactly one candidate addition in the next durable membership generation, verified using the prior member-set digest. Revocation immediately removes access without depending on successful membership removal; retired certificate pins/public keys cannot be re-enrolled and fresh credentials can be explicitly paired after future membership removal. Trust access checks fresh cluster/node binding and membership, generation, certificate validity; no implicit promotion.
- Bounded to 32 live/provisional peers and 128 total grants+retired entries; reserve retirement capacity at approval so revocation cannot be blocked by the tombstone cap. Existing 64 KiB record limit still enforced. Future explicit tombstone compaction, credential renewal and cluster-wide trust distribution/recovery are outstanding. Ledger is local-only and backup-excluded; simultaneous host-record rollback requires independent fencing. No HTTP routes or automatic admission.
- 42/42 focused HA tests (8 files) passed, incl. approval cancellation race, durable restart, exact member-set admission, multiple peers, revocation with member present, wrong identity and reused retired key. Targeted ESLint and full typecheck passed. No new dependencies.

## Phase 2e/f — native join code and bounded private bootstrap
- Copy/paste versioned join code contains the short-lived secret, primary public leaf certificate/pin, exact private IP+port and invitation scope. Strict bounded canonical decode, no URLs or DNS resolution; RFC1918, CGNAT/Tailscale-class and IPv6 ULA literal addresses allowed, public/wildcard/mapped/zone addresses rejected. Explicit local interface ownership required for network binds, fail closed if enumeration unavailable; loopback safe for tests. No Tailscale account or paid service required by this primitive.
- Explicit expiring dedicated HTTPS TLS 1.3 bootstrap listener, only POST /ha/v1/claim, bounded request size/headers/connections/attempts/time, no global proxy agent on pinned client, no redirects or token in URL/logs. Validates fresh primary cluster scope on each claim; accepts actual joiner's certificate only when its public key matches the signed proof, persists provisional record before acknowledgment. Closes after claim or expiry. No production listener auto-start, workload/membership admission, or shared data transfer. Network errors can mean unknown outcome; no automatic retry of claim.
- 45/45 HA tests (10 files), targeted ESLint and full typecheck passed. Actual loopback HTTPS tests cover successful pinned provisional join, self-join, stale generation, invalid/oversized body and unexpected routes. Environment denies OS interface enumeration and has no Docker/PG CLI; real LAN/Tailscale and two-host integration remains untested. No dependencies added.
- Next: durable join-side intent and interrupted claim recovery, signed roster/admission protocol after preflight, trust and credential lifecycle, operational transport path selection. Do not activate or expose until real host integration and all gates complete.

## Phase 2g — durable receiving-node intent
- Explicit standalone local identity and exact code digest bind the join-side intent. Persist "prepared" then "claiming" before sending, then "claimed" only after the primary acknowledges a durable provisional record. No raw token/code persisted, no automatic retries after unknown outcomes; only unsent intent can be locally discarded. Claimed/uncertain intent requires authenticated primary reconciliation (future signed decision/admission workflow).
- 46/46 focused HA tests (11 files) passed, targeted ESLint and full typecheck passed. Actual pinned HTTPS successful claim now verifies receiving-node journal restart; dropped TLS verifies unknown outcome stays claiming and cannot retry/reset locally. No new packages.
- Publish isolated secure pairing/transport milestone after normal full precommit and prepush hooks (NOT complete user-facing enrollment). Remaining: preflight-bound signed admission/rejection and trust distribution/rotation, full authorization and runtime startup/installer integration; preregistration and settings UI after approved mockups. Phase 2/3 cross-depend on Phase 4 preflight, so complete isolated verification/build milestone before building preflight and the admission coordinator.

## Phase 2 milestone regression correction
- Normal full precommit: 2,432/2,433 passed, 419/420 suites. The single failure was an HA-introduced violation of the platform process boundary (direct child_process in node-identity), not an unrelated failure. Fixed through existing allowlisted platform.run and a narrow validated platform/node-certificate wrapper; no bypass/exception to boundary test. Real certificate tests still pass. Combined HA + platform boundary 50/50, typecheck passed; targeted lint zero new errors/warnings (existing complexity warning in unchanged run implementation). Full precommit/build rerun required before publishing. Prep preflight in separate draft while the regression ran; no changes to tested checkout during run.

## Phase 4a — compatibility and storage measurements (dependency for admission)
- Implemented pure preflight with exact Homeio/schema & Linux architecture compatibility, Docker API version, CPU/RAM budgets, existing workloads/data, required dataset consistency, one-to-one path mapping, shared-filesystem grouping, per-filesystem bytes/inodes, conservative staging plus max(1 GiB, 5% capacity, explicit reserve), projected 15% free warning, arithmetic overflow blocks. Matching verified replica metadata may be recognized but initial preflight never credits its existing bytes; incremental plans must establish exact reuse. Report has full measurement digest and semantic plan digest (free byte/inode changes require revalidation, not mapping reapproval).
- Reused existing descriptor-relative storage scanner with opt-in replication accounting, logical sparse size vs allocated size maximum, hardlinks counted conservatively, largest file staging and root entry. Default UI scanner behavior unchanged. Incomplete/skipped inventory (mounts, symlinks, special/unreadable/depth/time limits) blocks instead of undercounting; safe link/external volume policy is outstanding. Target probe opens every directory component no-follow, groups ext4/XFS by mount device, canonicalizes bind aliases, checks exact path/mount after inspection, returns actual usable bytes/inodes and empty/unknown state. Optional tiny private capability probe only on explicitly selected empty target verifies case sensitivity, mode, UID/GID; unsupported FS or unverified semantics fail closed. This sandbox runs non-root on overlay; actual ext4/XFS write/ownership probes not exercised yet, other pooled/network FS intentionally unsupported until accurate pool accounting is verified.
- 71/71 combined focused tests (16 files: HA, existing storage and platform boundary), full typecheck passed. Removed new preflight complexity warning; existing storage scanner warnings remain. No new dependency or data transfer. Full regression/build must rerun before publication. Next bind preflight approval and fresh measurements to exact provisional peer and signed admission, then further network/replication gates.

## Phase 4b — enforce preflight at provisional trust approval
- Staging peer trust now requires the exact invitation/cluster/primary/target/generation, fresh source+target measurements and fresh local-admin plan approval. Recomputes preflight inside the locked approval transition; blocks insufficient space, mismatched plan/identity or stale evidence. A small free-space change may pass only if the same approved semantic plan still satisfies fresh capacity checks. Persists plan and evidence digest on the grant for future signed admission. Reports must come from trusted collectors and actual local admin workflow; no HTTP API or membership admission wired.
- 54/54 focused HA tests (13 files), targeted ESLint and full typecheck passed, plus previous 71/71 combined tests for scanner/boundary. Re-run full normal hooks after this correction/milestone. No dependencies, production changes or PR.

## Pairing/preflight milestone — published
- Normal precommit passed 2,441/2,441 tests across 422 files and lint-staged; normal prepush production build/typecheck/server build succeeded. Published identical verified tree 40c3f4f8784dccb792078b3de16d14eef79629bd as 063381d6b51d4951324a2616708d93038a8896b1 on feature/native-ha-cluster. Earlier cumulative patches are superseded by published code.

## Phase 2h / Phase 3a — signed admission and private route selection
- Preflight revalidated at activation, signed exact-generation receipt contains complete pinned roster and preflight digests. Receiver verifies pinned primary, local identity and locally approved plan, persists receipt, then verifies matching standby state and installs roster without overwriting changed/revoked trust. Acknowledgment binds exact receipt and receiver signature; no further invitation until prior admission acknowledged or explicitly revoked. Local independent marker checked in ack helper; actual runtime isolation/startup guard remains unintegrated. Disposable localhost end-to-end test exercises proof, receipt, standby state, marker, trust and acknowledgement; no protected workloads launched.
- Demand-driven bounded private path selector prefers LAN then existing Tailscale/private VPN. Only confirmed transport failure permits fallback; identity/scope mismatch fails closed, bounded cooldown, cancellation, no idle polling or automatic replay of non-idempotent operations. Actual network probes must be pinned mTLS with live membership/role checks; real LAN/Tailscale host integration still pending.
- Final 58/58 focused HA tests across 15 files passed, targeted ESLint and full typecheck passed. No dependencies added. Full precommit/prepush for this next isolated milestone still required. No deployment, runtime setup wiring, full data replication or manual failover yet.
- Next: operational mTLS status/preflight transport, receipt rejection/reconciliation and credential renewal, then bounded audit logs/resource limits/replication/workload/ingress/failover gates. Proceed from exact published base plus current verified patch, never reapply earlier cumulative patches.

## Phase 3b — actual read-only operational transport
- Explicit bounded private HTTPS TLS 1.3 listener for only POST /ha/v1/status. Actual pinned client cert must match current durable allowlist and current cluster/node/generation; independently loaded enrollment marker must match current local membership, and state/marker are reread around trust lookup. Minimal nonce-bound status only; no arbitrary RPC or data access, no ownership inferred from a health result. Explicit TLS trust refresh destroys sockets; per-request trust rejects revoked peers even before refresh. No auto-start/runtime integration.
- Actual pinned client uses literal vetted IP, explicit agent, bounded body/time, cancellation, no redirect or retry. Client rechecks local state/trust after status success. Definite transport failures permit on-demand path fallback; stale scope/mismatched identity or ambiguous TLS failures halt. Localhost tests cover real mTLS, actual network refusal fallback, wrong key under same name with no fallback, stale generation/marker, revoked trust and refresh. 59/59 focused HA tests, targeted ESLint and full typecheck passed; extra wrong-key test reran successfully. Real LAN/Tailscale host tests remain pending.

## Phase 5/6a — bounded audit and resource primitives
- Host-local 128-event durable audit ring, fixed 64 KiB store cap, sequence/cursor gap reporting, strict milestone/reason/UUID/numeric fields only. No unrestricted messages, paths, tokens, raw errors or per-chunk logging. Actual audit integration at operation transitions, authorized support export and alerts remain pending; no background activity when unused.
- Demand-driven process-local replication budget: one active operation, one <=256 KiB chunk, adjustable 64 KiB/s–128 MiB/s (default 8 MiB/s), cancellation, capacity callback at start and at most 16 MiB or 5 s of ongoing work between checks. No queued work or idle timers. A blocked/failed chunk cannot be bypassed by the same operation, stale gate rejects, and even a discarded in-flight promise holds the gate until it settles. Adapter must cooperate with cancellation and enforce declared chunk size; durable cross-process operation locks, actual storage check and workload fencing remain separate gates.
- Focused 67/67 HA tests across 18 files passed. Final targeted ESLint and full typecheck passed; full precommit/prepush pending. No dependencies, production integration, file/DB replication or failover yet.

## Admission/status/audit/resource milestone — published
- Normal full precommit passed 2,454/2,454 tests across 427 files, lint-staged passed; normal prepush production build, typecheck and server build succeeded. Published identical verified tree 6a5c768f854879fc7759cdc8480e38db95d9acca as 8c0d0aba87f0ce27bb4be43ac61f9b64016b8740. Previous checkpoint patches superseded.

## Phase 7a — explicit database policy
- Classified all 31 current Homeio tables and every settings column as shared, node-local, derived or adapter-required. Exact table/column name coverage rejects added/missing/duplicate/unreviewed schema members. Actual Drizzle schema coverage test, including settings. Users/TOTP, app stacks, file history, encrypted integrations, scheduler and ingress remain adapter-required; sessions, pairing codes, node-local network identity are never copied. No live DB access, SQL, raw copy authorization, token or key transfer. Runtime DB introspection, exact type/FK/migration checks, transactional adapters and safe local management remain required.
- 3/3 dedicated data-policy tests, targeted ESLint and full typecheck passed. No dependencies or production integration. Next: explicit approved file root/layout and verified staged data transfer, along with authenticated preflight evidence and DB adapter work.

## Phase 8a — isolated verified file staging
- Actual bounded byte transfer to private host-local staging via existing descriptor-relative no-follow directory opener. Exact UUID object, length and SHA-256, 256 KiB chunks through replication budget, private file mode, partial-write handling, fsync and atomic no-replace hardlink publication. No peer-controlled filesystem path. Corrupt/short/cancelled transfer cannot publish a partial file, and existing files/symlinks are not overwritten. An ambiguous crash during publication requires explicit revalidation; this is not a complete replica checkpoint or data activation mechanism.
- 4/4 dedicated actual filesystem tests passed on Node 22.24.0, targeted ESLint and full typecheck passed. Test environment uses local disposable filesystem, not real ext4/XFS multi-host setup. Next: revalidate staged objects for interrupted-transfer recovery, then durable manifests/approved roots and consistent DB checkpoint coordination. No production or new dependencies.

## Phase 8b — restart-safe staging verification
- Revalidate completed staging objects with bounded reads through the same rate/cancellation gate, exact length/digest, mode/owner/single-link checks, stable inode/device/timestamps and path identity. Missing, corrupt or linked objects are never repaired or removed implicitly. Verify private staging directory identity immediately before and after publication; replacement during transfer fails closed (no write into the replacement).
- 7/7 dedicated filesystem tests passed (incl. restart reuse, same-size corruption, hard/symlink and directory replacement), targeted ESLint/full typecheck passed. Verified recovery remains object-level only: source manifest, complete checkpoint and durable recovery coordinator still required. No runtime activation.

## Phase 8c — bounded, deterministic streaming replica manifest
- Scope binds cluster/generation/source/target/checkpoint/previous checkpoint/approved plan/dataset. Canonical depth-first byte order, explicit root and parent directories, strict relative paths, exact length/digest, UID/GID/mode/nanosecond mtime, stable dataset-relative UUID object IDs. No unbounded filename list: bounded path depth, running hash/totals, 10M-entry cap, safe integer checks. Duplicate, missing-parent, traversal, invalid metadata or unordered input poisons the manifest, never silently skipped. The digest covers scope, all entries and final totals.
- 4/4 focused manifest tests passed, targeted ESLint and full typecheck passed. Still needs trusted source collector, actual approved-root binding, supported metadata/xattr/ACL semantics, signed manifest-set and durable whole-checkpoint commit. Special modes/links/unsupported metadata must block until an adapter is proven, not silently lose attributes.

## Phase 7b — approved local dataset layout binding
- Read-only descriptor-anchored native mount identity, including device, mount ID, physical filesystem-relative path and inode, rechecked before returning. Local layout digest binds exact approved dataset IDs, selected roots and explicitly supplied protected roots. Rejects overlapping paths, same-filesystem parent/child bind aliases, identical inode aliases, broad filesystem roots, fixed sensitive system paths and unsupported selected filesystems. No filesystem writes or network paths. Installer/coordinator must supply full protected-root inventory and remeasure before use; this is not permission to read/copy arbitrary host paths.
- 3/3 dedicated tests (actual local mount identity and symlink rejection plus synthetic overlap/alias/drift cases), targeted ESLint/full typecheck passed. No real ext4/XFS dual-host probe or runtime integration yet. Next whole-checkpoint manifest-set and durable journal, source collection/metadata adapters and authenticated transfer, DB/workload/ingress/failover.

## Phase 8d — exact complete checkpoint set
- Bind the complete locally approved dataset inventory (including an explicitly identified nonempty Homeio logical database dump), every manifest scope and digest/summary, matching cluster/generation/source/target/checkpoint/previous checkpoint/plan, and consistency mode. Order-independent dataset assembly, strict duplicate/missing/unknown rejection, bounded 512 datasets and checked totals. Database dump presence is not validity or restore evidence; real consistent source collection and DB adapter required.
- 84/84 combined HA tests before this addition, then 8/8 manifest/set tests passed and final 4/4 checkpoint-set tests after explicit Homeio DB binding; lint/full typecheck passed. Next durable receiver checkpoint journal and signed source receipt. No runtime integration.

## Phase 8e — durable receiver checkpoint journal
- Private atomic bounded host-local journal: revision CAS, exact cluster/target binding, receiving -> verified -> committed local checkpoint pointer, previous committed reference preserved. Reject stale/duplicate/mismatched history, older generation, changed receipt/layout/summary, premature commit and invalid local verification evidence. Verification digest binds entire checkpoint summary, signed-receipt reference, approved layout, future actual database validation and staging seal. Restart resumes exact pending state; missing/corrupt records are never regenerated. No files deleted, database restored, ownership or promotion granted. Coordinator must independently authenticate, verify actual stored data and DB restore and enforce fresh state/marker/locking before using these internal methods.
- 8/8 set/journal tests initially, final 5/5 dedicated journal tests including verified-summary modification detection, targeted ESLint/full typecheck passed. Next signed ordinary-replication receipt, then actual source/file/DB coordinator and transport. Normal full hooks required before publication.

## Phase 8f — signed ordinary replica checkpoint receipt
- Actual Ed25519 signature over canonical entire checkpoint set, current source/target certificate pins, bounded 5-minute admission lifetime. Primary-only signing, standby-only verification with freshly read durable membership/marker/active trust, exact scope/approved plan/previous digest, actual signature and pin checks. Long-running transfer may resume an expired receipt only by matching exact digest loaded from an already-admitted local pending record and revalidating current trust/scope; never an HTTP bypass. Does not authorize promotion or post-quarantine final handoff, which needs explicit separately fenced protocol.
- 4/4 receipt+status tests passed (actual node certs, changed content, scope/history, revoked trust, stale marker, expiry/recovery), lint/full typecheck passed. Combined 96/96 HA tests across 25 files passed. No new dependencies or production runtime. Normal full precommit and prepush next, then publish. Actual verified source collection, metadata/DB adapters, authenticated file transport, workload/ingress/failover and real multi-host tests still required.

## Phase 8g — native source inventory and verified local transfer
- Native fixed Python3 helper, descriptor-relative no-follow/O_PATH traversal, actual SHA-256, canonical bounded private manifest spool, rate and capacity limits, explicit unsupported metadata rejection. TypeScript ingests bounded fatal-UTF8 lines and recomputes the typed manifest; source files read via validated descriptors and pass actual chunks through the existing rate gate into private SHA-256-verified staging. No production writes, no workload or peer network integration. Requires a quiesced source, approved disjoint roots and complete checkpoint verification; host-local staging alone does not grant ownership.
- 106/106 HA and platform boundary tests across 27 suites passed, including real Python process, cancellation, source-byte transfer with multiple chunks/empty file, changed and symlink-substituted source rejection; targeted ESLint and full typecheck passed. Tests use disposable overlay filesystems; actual ext4/XFS, metadata adapters and Docker runtime packaging remain unverified.

## Phase 7c — PostgreSQL catalog compatibility inventory
- Fixed, bounded read-only repeatable-read Postgres catalog queries fingerprint reviewed Homeio table/column names, data types/defaults, constraints, indexes, triggers, migration ledger, server major, locale and extension compatibility. Exact existing table policy, unknown public relations and missing/empty ledger block. Does not read application rows, log catalog expressions, copy secrets, dump or restore databases.
- 5/5 focused mocked-Postgres tests passed, targeted ESLint and full typecheck passed. No PostgreSQL server/client or Docker available in this executor: actual SQL and migration compatibility need a disposable real PostgreSQL integration test. Compatible catalog digests are only preflight evidence, never a restore authorization. Next: actual consistent dump/isolated restore, adapters, authenticated transport and runtime orchestration.

## Phase 8h — real authenticated dataset transport
- Explicit single-dataset private-address HTTPS listener/client using pinned TLS 1.3 mutual authentication, current role/generation/membership/marker/trust checks before, during and after streaming, and signed checkpoint receipt admission on the receiver. Only a locally approved quiesced source/spool and exact scope/offer can be read. No peer-supplied path, shell, credentials, live destination or ownership changes.
- Bounded sequential binary framing (16 KiB metadata, 256 KiB byte chunks), source descriptor checks, rate/backpressure/capacity gates, streaming manifest reconstruction, exact size/digest verification, private no-replace object publication, target mount/inode binding, complete manifest fsync/no-replace publication. Staging attempts must start empty; failed attempts remain uncommitted for explicit recovery. Complete signed checkpoint reconstruction and actual DB restore validation still required before any activation.
- Actual loopback mTLS transfer and disposable local filesystem tests passed 20/20 across four suites (including a multi-chunk file, empty file, changed source, revoked target, wrong offer/plan, insufficient capacity, malformed/truncated/oversized frames, wrong SHA, trailing data and replaced staging directory). Targeted ESLint and full typecheck passed in isolated draft checkout. No real multi-host ext4/XFS or Docker workload test. Transfer is not yet wired into a production scheduler/API or manual failover coordinator.

## Phase 7c real PostgreSQL verification
- Ran two opt-in integration tests against a disposable PostgreSQL 16.16 server using actual Homeio migrations in two new test databases, loopback-only SCRAM authentication. Both passed: matching catalog equality across independent OIDs; added index changes fingerprint; removal restores equality; unknown table or empty migration ledger rejected. Previous mocked PostgreSQL checks remain 5/5. A temporary third-party embedded PostgreSQL binary was unpacked outside the repository only for this test; no runtime dependency or production data/credentials added. This validates the actual catalog SQL, not database data export, restore or takeover.

## Phase 7d — portable encrypted user accounts with actual staged PostgreSQL restore
- Standby-signed checkpoint-scoped ephemeral X25519 recipient offer with current durable role/trust, freshness and exact scope validation, source ephemeral key, HKDF-SHA256 and AES-256-GCM with field/offer-bound AAD. The account row is sealed to the standby; source key/session key is never exported. Source decrypts the existing TOTP and backup-code hash ciphertext only in memory; target reencrypts them using its own local Homeio key. Reject partial enrolment, unreadable secrets, altered offers/tags, wrong scope, recipient revocation and expired new offers. Recipient key/header must be securely persisted and authenticated by complete checkpoint coordinator; current implementation does not wire key exchange or persistence.
- Fixed bounded keyset-paginated read-only snapshot export; exact staged DB name plus local checkpoint marker/nonce, fixed parameterized insertion and full ordered snapshot digest verification; failed restore rolls back the staging transaction. No write to production, no sessions imported, no workload activation. Caller must provision isolated database and marker, hold common snapshot and verify whole checkpoint. User accounts are ONE database table adapter; all remaining data policies still need real implementations.
- 3/3 focused tests and real PostgreSQL 16.16 integration 1/1 passed, using 66 users through 64-row pagination, actual migration schema, separate source and target local encryption keys, existing session left behind, rejected wrong marker and digest with rollback to zero staged users. Targeted lint and full typecheck passed. No standard runtime secret/session logging or new dependencies.

## Phase 7e — Cloudflare intent and shared settings staging
- Reusable DB staging guard checks exact generated checkpoint DB name, local marker/nonce and repeatable-read transaction. Read only selected shared appearance, quiet hours, DND and Cloudflare settings from the same source snapshot as accounts. Validate complete credential triples; decrypt source credentials and seal to the recipient, reencrypt using its own Files credentials key. Target updates only the explicitly selected columns of a caller-seeded singleton in isolated staging and forces the tunnel disabled; returns nonsecret desired enable/domain for separately fenced activation. No Cloudflare API, tunnel or production workload operations.
- Real PostgreSQL 16.16 with actual migrations: 6/6 account/catalog/combined ingress tests passed, including 66 accounts, node-local storage/Tailscale/telemetry preservation, separate destination settings key, source partial/unreadable ciphertext rejection, wrong digest/marker, and tampered ingress rollback of staged accounts and settings. Targeted ESLint and full typecheck passed. Remaining mixed settings fields and other data-policy adapters are not replicated yet. No key/session copying, no deployment.

## Phase 7f — eleven explicitly reviewed portable tables
- Fixed shared-table allowlist, bounded PostgreSQL cursor under the common source transaction, sealed per-record content with exact ordered keys, row/column and digest checks. Raw JSON text preserves PostgreSQL arbitrary-precision JSON numeric values. Restore only to empty tables in the marked staging DB with fixed SQL parameters and normal FK constraints; rollback on failure.
- Actual PostgreSQL 16.16 integration exported/restored desktop links, file-history settings, photo albums/people and album membership alongside users/ingress. Precision 9007199254740993 preserved. Photo row was an explicit test fixture; actual photo/path/embedding adapters still required. 6/6 real PG tests, targeted lint and typecheck passed.
- Six additional allowlisted adapters: custom store apps, container customizations, notifications, MCP credentials, scheduled tasks, and app health. Scheduled jobs and autoheal are staged inactive, with desired state retained in sealed records; runtime history and counters are reset. Real PostgreSQL combined integration, lint and typecheck passed. No promotion or workload start is wired yet.

## Phase 7g — Files credentials and records
- Google Drive credential triples are decrypted only in the source process, sealed in transit/checkpoint and reencrypted with the standby's local key. Optional refresh tokens remain absent; partial groups and wrong keys fail closed. Portable record key digests replace plaintext primary keys, particularly public bearer link tokens. Files favorites, public link and trash metadata preserve canonical virtual paths; physical target layout and path compatibility must still be checked by the complete coordinator before activation.
- Actual PostgreSQL integration passed 6/6, including correct destination key, absent refresh, partial credentials, path traversal rejection, key-digest tampering rolling back the whole staging transaction, public token secrecy, and restored metadata. Targeted lint/typecheck passed.

## Phase 7h — shares, version history, and photo catalogue
- Six further table adapters handle local and network share definitions, file version history, photos, embeddings and faces. Network passwords use destination-key rewrapping, virtual paths are validated, large version rows are bounded to 256 KiB with authenticated 64 KiB UTF-8 chunks and smaller SQL cursor batches; history payload/digest and storage size are validated. Photo restoration fails without an explicit destination photo/thumbnail and model compatibility verifier; the native coordinator must implement this verifier. No share mounts or model workers are started.
- Real PostgreSQL combined test passed 6/6 after lint refactoring, including multiple authenticated chunks in a 128 KiB text version, actual photo foreign keys, target share password re-encryption, and rejection/rollback when no photo verifier is supplied. Test photo/model compatibility callback is a fixture, not a real model or filesystem check. Targeted ESLint/typecheck passed.

## Phase 7i — app stacks and remaining mixed settings
- Every classified nonlocal/nonderived table now has an explicit staged adapter. App stacks reject transitional operations and require trusted compatibility proof for preserved compose/data paths, ports and service URL; no blind bind-mount rewriting or start. App env remains sealed until staging. All remaining settings have explicit selection and strict source credential decryption; Google OAuth credentials reencrypted locally, runtime integrations (SMTP/push/webhooks/offsite, domains/relay, photo workers, app updates, MCP) disabled during staging and retained as sealed desired state. Local Tailscale/VPN/identity/storage/telemetry/onboarding unchanged. Applying the desired state still requires a fenced activation transaction.
- Real PG 6/6, lint/typecheck passed, including all twenty-two table adapters, account/ingress/remaining settings, app environment, target Google key and rollback on tampered integration secret. Stack and photo compatibility proofs in this test are explicitly fixtures, not native workload/physical data verification. Full transactional coordinator and native fencing/activation pending.

## Phase 7j — consistent encrypted database bundle
- Capture all classified portable records in one repeatable-read read-only PostgreSQL snapshot, including an in-transaction catalog fingerprint, scope/recipient header, per-table digests and sealed integration intent. A private 0700 local spool, 0600 exclusive files, bounded line/row/budget limits, complete ordered adapter inventory and durable manifest-last write avoid memory growth and partial checkpoint admission. Source failure/abort requires incomplete spool cleanup. Staging requires exact scope/header/manifest digest, catalog match, correct marker, exact file inventory, empty local/derived tables, and caller-supplied true photo/stack compatibility proof. All writes occur in one stage transaction; no activation or live DB swap.
- Real PG 6/6 tests passed including full 24-adapter capture/restore from actual encrypted spool files, 66 users, forced insufficient spool budget with no final manifest, wrong manifest digest rejection, late corruption after earlier tables restored rolling back all inserts, and clean retry. Targeted ESLint/typecheck passed. Full precommit/build for 7i in progress; this 7j draft has not yet run full suite. Whole checkpoint transfer, durable recipient private key and runtime fencing still require integration.

## Phase 7k — durable recipient key
- Persist one checkpoint-specific X25519 private key under an excluded private local directory, AES-GCM wrapped with HKDF from the local Ed25519 identity and offer digest, 0600 durable local record. Repeated offer requests reuse the same authenticated key; expired offers not reissued. Reopen after restart checks current membership/trust, exact scope/signature, identity-wrapping authentication and public-key equality. Missing/corrupt record fails closed without regeneration of the same checkpoint key. Retention/cleanup and authenticated network exchange still need native coordinator wiring.
- Actual focused tests 7/7, targeted ESLint/typecheck passed; key reopening, corruption and missing-key refusal proven. All prior real database bundle/rollback tests remain green.

## Phase 7l — authenticated checkpoint key exchange
- Optional recipient-offer endpoint on the existing private mTLS status listener (no extra service) requires a locally approved exact pending checkpoint scope, current primary certificate/membership and standby role, and rechecks admission/trust after durable key generation. Source uses a single bounded pinned request and validates the signed offer before capture. No private key in response, no general RPC, no arbitrary scope allocation or ownership change.
- Actual loopback mTLS test passed including encrypt/decrypt using durable key, unapproved checkpoint and revoked admission/trust rejection, plus the existing network path fallback tests. Targeted lint/typecheck passed. All 7i adapters fully tested (2504 standard tests, 3 opt-in real PG separately passed), production build and server build passed, published in 57b0c6de36cb697028b6410ed491da37e30d367a. Native coordination, runtime fencing, activation and UI still outstanding.

## Phase 7m — native isolated PostgreSQL stage provisioning
- Create a checkpoint-specific DB against trusted local PostgreSQL connection configuration only, use actual shipped migrations, compare exact catalog, copy ONLY node-local singleton settings from local install, generate and persist marker/nonce with durable local creation record. Existing/incomplete stage cannot be overwritten; reopening checks local ready record, matching catalog and marker. No DROP, live DB switch or ownership change. Requires local role CREATE DATABASE privilege, which must be checked during admission; stale stages need explicit recovery/retention.
- Actual PG 7/7 passed using the new provisioner rather than test-only marker setup (separate source, local target settings DB and fresh isolated staging DB); duplicate creation rejected, reopen and nonce verified, target settings preserved, all prior end-to-end bundle rollback/retry tests green. Targeted lint/typecheck passed.

## Phase 12a — signed handoff, coordinator, materialization (2026-12-30)
- Receiving-side promotion now exists: standby -> quarantined (gen+1, owner=null) -> primary (gen+2) as two durable steps mirroring the source journal, so marker advances one generation at a time and a crash mid-promotion leaves the node quarantined. Signed Ed25519 handoff grant (10-min TTL, pin-bound) is issuable only from the durable checkpointed stage; target verifies grant + locally committed checkpoint digest; signed ack verified before source records committed. Abort only before isolation; committed former source reconciles to standby only with verified reverse-checkpoint evidence. Primary may remove exactly one non-primary member (revocation checked by caller). Automatic/heartbeat promotion remains impossible by construction: an unreachable primary cannot sign a grant.
- Final-checkpoint deadlock resolved: checkpoint capture/sign/transfer primitives accept ordinary replication (no operation) or the final checkpoint of a prepared transfer to exactly that target; isolated/checkpointed/committed sources can never checkpoint. Coordinator must quiesce before capture and records isolation immediately after target commit.
- New coordinator.ts: process operation lock (re-entrant per operation), audit milestones, progress, source-driven manual switchover (prepare -> quiesce -> capture -> serve -> isolate -> checkpoint-recorded -> grant -> ack -> committed), pre-isolation abort+resume, post-isolation fail-closed, target acceptSwitchover (promote durably, activate, ack; activation failure leaves primary-not-serving), former-source reconciliation, divergence classification (never auto-resolved), checkpoint retention decision, canonical databaseValidation/stagingSeal evidence digests. Byte/workload steps are injected ports for runtime adapters.
- New materialize.ts: verified staged objects -> empty private tree restoring paths/modes/mtimes, per-file re-verification, ownership require/current-user policy, atomic no-replace publish helper. Checkpoint journal gained explicit discardPending for failed/interrupted replication (committed history untouched, no bytes deleted).
- Tests: baseline HA 118 passed/3 skipped (real PG opt-in). New handoff+coordinator/materialize tests pass; targeted ESLint clean; full typecheck passes (Node 22.24.0 via npm exec, npm ci 806 packages). Runtime wiring (env opt-in, role guards, control plane, enrollment/UI, activation adapters) is next; multi-host/Docker/PostgreSQL activation still unproven.

## Phase 10/11/15a — runtime role guard, ingress/app guards, Settings UI (2026-12-30)
- Opt-in env HOMEIO_HA_ENABLED (default off) + HOMEIO_HA_STATE_DIR (private node-local, outside replicated/backup roots), documented in .env.example. Disabled = standalone, shared writes allowed, no HA files/timers; existing installs unaffected.
- ha/runtime.ts: fail-closed disposition from durable state+marker, globalThis-cached (bundle-duplication safe), 15s refresh only when enabled. Clustered primary needs peer ownership verification (or single-member cluster); local files alone never grant writes. Status contract lib/shared/contracts/ha.ts exposes no secrets/paths; automaticFailover reported disabled-no-fencing.
- instrumentation.ts resolves HA disposition before shared-writer starters and gates them (stale ops, compose repair, shares, backup, scheduled tasks, auto-update, health, photos, cert renewal, remote access, VPN, catalog sync, telemetry) when this node is not the writer; node-local metrics/USB/management keep running.
- Guards at chokepoints: startStoreOperation (all lifecycle callers; stop always allowed for demotion) and activateCloudflareTunnel (deactivate always allowed). Both no-op when HA disabled.
- GET /api/v1/settings/ha (session, readable on standby) + Settings "High availability" section (role/members/generation/operation, blocked reasons in plain language, failover/failback controls disabled until enrollment+verified checkpoint exist, manual-failover explanation). Query key haStatus.
- Tests: runtime guard 3/3 (disabled, unconfigured fail-closed, standby blocked, single-member primary verified, multi-member primary blocked without peer proof), settings suites pass, targeted ESLint clean, typecheck passes. Enrollment create/join service, control-plane RPC and activation adapters remain; UI mockup/maintainer approval still required before upstream PR.

## Phase 2i/15b — enrollment service + elevated APIs + UI actions (2026-12-30)
- ha/service.ts: provisionHaNode (private node-local records; stores create their own dirs and fail closed on disappearance), recordHaState (CAS then marker advance), createHaCluster (standalone -> single-member primary gen 1), issueHaJoinCode (single-use <=10min code + bounded private bootstrap listener), claimHaJoinCode (durable intent, unknown outcomes stay claiming), pendingHaPeer, cancelHaInvitation. Admission/preflight approval remains a separate explicit step; nothing here admits membership or transfers data.
- Elevated (password re-auth) APIs: POST /api/v1/settings/ha/cluster, POST+GET /api/v1/settings/ha/join-code, POST /api/v1/settings/ha/join. Join code returned once to the elevated admin, never logged.
- Settings HA section now offers Create cluster / paste join code (standalone) and LAN/Tailscale address + Create join code with secret display (primary), with elevation guidance and blocked-reason text. Failover/failback remain disabled until enrollment + verified checkpoint wiring lands.
- Tests: service provision/create/join-code 1/1, targeted ESLint clean, typecheck passes. Two-node claim/admission/preflight/control-plane and activation adapters are next; real LAN/Tailscale unproven.

## Phase 3c/2j — admission workflow + authenticated control plane (2026-12-30)
- Service admission: approveHaPeer (stage approval vs fresh preflight evidence, membership gen+1 adding exactly the pending peer, activate trust, signed receipt), acceptHaAdmission (local preflight approval, persist+verify receipt, marker before standby state, install roster trust, signed ack), acknowledgeHaAdmission. No invitation issues until ack (pairing-enforced).
- New control-transport.ts: pinned mTLS POST /ha/v1/control, exactly four kinds (checkpoint-offer, handoff-grant, admission-receipt, checkpoint-status), 256 KiB bounded bodies, scope/trust checked before and after handling, messageId-bound responses, no generic RPC and no automatic retry (lost response = unknown outcome, reconcile from journals).
- Tests: real loopback mTLS control delivery + revoked-peer rejection 1/1, targeted ESLint clean, typecheck passes. Preflight evidence collection from live measurements, checkpoint/activation adapters and peer endpoint configuration remain; LAN/Tailscale two-host unproven.

## Phase 8i/9a/10b — checkpoint adapters and workload control (2026-12-30)
- ha/adapters.ts binds coordinator ports to existing primitives: capture (recipient sealer -> encrypted DB bundle -> inventories -> set -> signed receipt), serve (single-dataset listeners + control-plane checkpoint-offer; target fetches/commits before responding), receive (verify receipt -> journal begin -> fetch datasets -> materialize DB dataset -> isolated stage provision/reopen -> transactional bundle restore -> canonical evidence -> journal verify/commit; failures leave pending journal + staged bytes for explicit recovery).
- Real stack/photo compatibility verifiers: compose/app-data paths must exist under local stacks/app-data roots; photo paths under local files root, embedding dimensions must match locally configured model dimensions (unknown model blocks).
- readDatabaseBundleManifest exported for verified materialized bundles; restore re-checks digest in-transaction.
- Workload quiesce (deactivate Cloudflare tunnel, stop running apps via lifecycle chokepoint) and start helpers; stop always allowed by role guard, start requires writer role.
- Full HA suite: 131 passed, 3 skipped (opt-in real PostgreSQL), targeted ESLint clean, typecheck passes. Remaining before production claim: preflight evidence collection from live measurements, peer endpoint/dataset config persistence + UI, DB activation swap + ingress activation wiring, scheduler, two-host LAN/Tailscale/Docker/power-failure acceptance tests, maintainer mockup/PR.

## Phase 12b/13/14/15c — config, activation, scheduler, fault injection, matrix (2026-12-30)
- Pushed checkpoints: 01df389e3e91009435a08a0f5b8fb23df2bbb5d5 (handoff/coordinator/runtime/enrollment/UI), 29113c878c7349792f238eae56bcfb0a6d98ef76 (admission/control/adapters/operator guide) to feature/native-ha-cluster.
- ha/config.ts: durable node-local peer/dataset/plan configuration (no secrets), private endpoint only, non-overlapping roots, database-checkpoint dataset required, automaticFailover literal false. GET (session) / PUT (elevated) /api/v1/settings/ha/config; save requires peer is a cluster member.
- ha/activation.ts: fenced staged-DB rename swap preserving old DB as <prod>_pre_ha_<prefix> (never dropped), marker-bound checkpoint check, rename rollback on failure; Cloudflare ingress activation from staged desired state with local token, fail-closed without token.
- ha/preflight-collector.ts: live source/target evidence from descriptor-relative scanner + mount probes + host capabilities; buildPreflightEvidence produces fresh evidence + compatibility report for admission approval.
- Coordinator: runReplication (ordinary checkpoint while remaining primary) + startReplicationScheduler (no overlap, non-primary skip, demand-driven). Service: runHaSwitchover/runHaSyncNow wired to adapters + control-plane grant delivery; startHaControlListenerService handles checkpoint-offer/handoff-grant/checkpoint-status with 12h bounded handler deadline (control transport gained bounded deadlineMs/handlerDeadlineMs). Instrumentation starts listener (HOMEIO_HA_LISTEN_HOST) + scheduler only when HA enabled+configured. Elevated POST /api/v1/settings/ha/switchover and /sync; Settings UI Sync/Fail over/Fail back enabled on primary when configured.
- Fault injection (fault-injection.test.ts, 10/10): crash state at every handoff stage blocks writes, dual-primary attempt rejected, grant replay + future-clock-skew rejected, serve disk-full abort+resume, grant-delivery failure stays quarantined, activation failure leaves primary-not-serving, concurrent operations busy, tampered staged file blocks materialization, journal discard/replay rules, config rejects public endpoint/overlaps/auto-failover, DB activation preservation+rollback, scheduler skip/no-overlap.
- docs/HA-TEST-MATRIX.md classifies acceptance areas A/N/H/B with named tests and exact two-host steps.
- Verification: HA suite 141 passed/3 skipped; real PostgreSQL (disposable embedded PG) database-inventory.integration 2/2 + user-data-adapter 5/5 (all 144 HA tests verified across runs); full regression 2,516 passed/2 failed/3 skipped, both failures known async flakes passing isolated 6/6; npm run lint 0 errors (223 pre-existing warnings); typecheck clean. Production build `NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=4096 npm run build` exit 0 (Next build + server build).
- Remaining: two-host LAN/Tailscale acceptance (docs/HA-TEST-MATRIX.md H items), real DB rename + ingress on hardware, Docker restart fencing proof, app-specific consistency, overhead benchmarks, maintainer mockup/PR. Automatic failover remains disabled by design (no safe fencing/quorum).
- Post-inventory gap closure: dedicated failback test (reverse signed handoff, former primary quarantined committed/failback) and Settings HA section UI test (standby, disabled Sync/Fail over without config) — 12/12 with fault-injection suite, ESLint clean.

## Merge note — parallel lines reconciled (2026-12-30)
- The entries below were written on two parallel branches that diverged after the Phase 12b/13/14/15c checkpoint, so overlapping fixes (dataset bind address, awaited quiesce, signed handoff transport) are described twice, once per line. They are kept in commit order — the remote runtime-repair/consolidation line first (committed 19:12 EST), then the local Phase 16/17 line (committed 20:21 EST) — rather than rewritten into a single history neither branch actually had.
- Readiness claims describe each line before the merge and must not be read as the merged tree's state. In particular the remote line's "activation not wired / production switchover refused" and the local line's "activation wired / two-node e2e passed" cannot both be assumed after merging: which behaviour the merged code has, and whether the e2e still passes, has to be re-verified on the merged tree before either claim is repeated.
- Both lines agree on the release gate: not production-ready, automatic failover disabled (no safe fencing/quorum), and real two-host LAN/Tailscale, Docker restart fencing, Cloudflare on hardware and power-loss acceptance still outstanding.

## Runtime repair checkpoint (2026-12-30)
- Fixed source dataset bind address (explicit local HA listen host; no peer-IP bind), dataset port overflow, normalized duplicate/overlapping root validation, awaited workload lifecycle completion with a bounded poll, verified stopped application states, recorded the attempted quiesce snapshot, and attempted ingress restore on pre-isolation abort. No workload restart if durable state abort fails. Inbound checkpoint history is now read from the receiving node via authenticated control RPC; corrupt/pending local history fails closed.
- Fixed signed handoff transport: only a durable checkpointed/quarantined source can send its exact signed handoff grant; wire generation matches the target's original generation; ordinary control requests remain blocked from quarantine. Certificate trust has explicit handoff-only access during quarantined state transitions. Loopback mutual TLS test exercises actual signed grant, target promotion logic, signed acknowledgment, tampered grant rejection and quarantine restrictions.
- Wired scoped database recipient offers through the runtime control listener. A new local durable reservation allows only one pending checkpoint key request until its predecessor is committed; receiver checks configured peer/plan, generation, scope, history and reservation. Pending reservations require explicit recovery if a transfer fails; do not delete records to bypass this.
- Verification in the recovered checkout with Node 24.24.0 (supported Node 22 not present): HA suite 149 passed / 3 opted-in PostgreSQL tests skipped; final focused retest 23/23 after refactor. Typecheck passed; targeted ESLint 0 errors. No Docker or PostgreSQL executable in this environment. No production data or servers touched.
- **Not release-ready**: admission receipt delivery and local preflight approval remain incomplete; ownership verification/role-managed background services not wired; actual file and DB activation, safe DB pool shutdown/reconnect, ingress activation, crash recovery and reverse-sync reconciliation remain outstanding. Target activation callback is only a status refresh; do not exercise switchover on real data. Ordinary periodic copying of live workloads needs a consistency policy, recipient/replica cleanup requires retention, and automatic failover must remain disabled. Full regression/build and real two-host acceptance are still required.

## Runtime repair checkpoint 2 (2026-12-30)
- Boot safety: enabled fresh configuration exposes standalone enrollment without authorizing shared writes. Disabled HA with a configured enrolled node stays fenced. Missing record files in existing directories fail closed and provisioning refuses to recreate state over independent enrollment evidence. Config reads no longer provision. Cached writer authority expires after 15 seconds, refreshes every 5 seconds, and stale asynchronous results cannot reopen writers across a durable state transition.
- Receiving verifies the exact locally approved dataset list and reconstructs its signed set before opening transfers and after independently verified manifests arrive. Rejects missing, duplicate, wrong-scope, changed-summary and oversized-spool offers; requires exactly one logical database dataset. Actual free capacity and inode checks protect the initial transfer/materialization and continuing reserve. This is not a disk reservation, and stage DB storage needs separate verification.
- The service previously acknowledged promotion with only a status refresh. Both source and target production handoff paths now explicitly refuse before modifying ownership until real data activation and recovery are wired. The API returns a specific unavailable error. Ordinary runtime replication refuses non-DB datasets until a real consistency barrier is implemented; it also requires fresh writer authority. Damaged configuration reads return an error instead of appearing absent. The coordinator's isolated handoff tests still run independently.
- Verification: complete HA suite 154 passed, 3 opt-in PostgreSQL skipped after boot, signed-set and stale-authority repairs; final focused runtime-adapters 5 passed (added capacity regression). Typecheck passed on Node 24.24.0; changed-file ESLint 0 errors, one pre-existing/remaining complexity warning in control handler before final capacity refactor. No actual Docker, PostgreSQL, LAN/Tailscale or production-safety validation in this environment.
- Remaining critical work: authenticated join admission/preflight routes and local validation, peer ownership verification with fencing and role-managed service lifecycle, truthful consistency barrier, recoverable staged files/DB activation with restart and ingress, durable retry/abort/reverse-sync reconciliation, retention and automatic failover fencing/quorum. Remove temporary runtime refusal only when these prerequisites are tested. No production rollout or PR approval. Full regression/build and two-host acceptance outstanding.

## Runtime repair checkpoint 3 (2026-12-30)
- Fixed replica staging reuse: each checkpoint is allocated exclusively under a private descriptor-anchored dataset staging parent, with canonical UUID name, no-follow parent/mount checks and fsync. Previous and failed checkpoints are not overwritten; DB materialization consumes the exact received checkpoint directory. Retention/recovery is still pending, so disk use can grow.
- Extracted resumable signed standby admission completion. Retry after receipt/marker/state/trust persistence uses the same approved intent and signed receipt without reapproving an altered plan. Fixed object-key-order comparison in installed trust, which caused legitimate retries to fail. Marker is verified before trust installation. Existing low-level source approval recovery remains incomplete.
- PostgreSQL activation primitive now disables new connections to both databases, waits for terminated backends, performs both renames atomically in one dedicated maintenance connection transaction, and only enables the new production name after commit. Preserved DB stays connection-disabled; failure leaves both fenced. Real disposable PG 17 test injected second-rename failure with an active connection, verified rollback/catalog names, then swapped and verified both old/new data. This is only the DB primitive, not live Homeio pool rotation, file activation or workload startup.
- Fixed target preflight mapping to use real filesystem-relative paths and conservative capacity/capabilities across all mappings on a shared filesystem. Added signed preflight measurement and admin-consent primitives binding node certificate, invitation, generation, freshness, measurement and local config digest. Forged/expired/swapped peers, changed config and incompatible reports fail. Not yet connected to the native preflight/approval API: never accept arbitrary unsigned UI evidence.
- Verification: supported Node 22.24.0 and disposable PostgreSQL 17.12, complete HA suite **162/162, 43 files**, update integration **1/1**, typecheck passed, changed-file ESLint 0 errors / 1 existing control-handler complexity warning. Prior full regression 2539 passed, 4 failed, 3 skipped; all failed cases passed focused reruns and skipped PostgreSQL passed in earlier checkpoint; production build passed for checkpoint 2. Full regression/build not rerun after checkpoint 3 changes. No Docker or real two-host test in this environment.
- Next: wire signed native preflight and elevated admission routes with config bound to approved measurements, durable source admission reconciliation, peer ownership proof/fencing plus role-managed jobs, consistent replication barrier, durable file/DB production activation and pool restart, ingress, retention, safe failback and automatic failover. Do not remove runtime switchover refusal before actual activation and recovery are wired. Do not deploy or open PR until tested and approved.

### WSL UI acceptance repair
- User reproduced a permanent password-confirmation error when creating a cluster. HA actions now reuse the existing elevation provider and typed HTTP 403 handling; cancellation leaves the operation untouched, and successful confirmation retries once. No server-side permission relaxation. HA UI and elevation provider tests 12/12, targeted ESLint passed; Docker rebuild and real WSL retest remain pending. Other checkpoint 3 limitations unchanged.
- WSL cluster creation then reached a generic state conflict with a generated standalone node ID. Docker runtime did not explicitly include the OpenSSL command needed by node certificate creation or Python required by inventory. Added both runner packages and executable smoke checks, plus safe cluster error-code logging. Node identity/service tests 7/7. Missing OpenSSL in the actual WSL container is not yet confirmed; no Docker execution here. If certificate creation left an empty identity directory in this disposable lab, inspect it before removing only the empty directory; never regenerate identity over existing enrollment.
- WSL user confirmed `openssl: not found` and empty private `/ha/identity` directory on the failed fresh primary. This confirms a missing runtime prerequisite; install the CLI and remove only the empty failed identity directory after checking standalone state and absence of enrollment marker. Do not reset either database. Retest creation/join before claiming success.

### WSL enrollment repair checkpoint
- User's real Docker lab showed primary pairing `pending` and standby intent `claimed` despite the generic join error; no membership admission occurred. Keep both durable records intact.
- Join API now returns the claim result directly rather than coupling that successful mutation to subsequent status retrieval. Exact same code on an already-claimed standalone node is acknowledged locally without replaying the bootstrap request. Unknown claim outcomes are still blocked and require reconciliation. Creating a new cluster with an existing join intent is rejected.
- Authenticated status now reports redacted enrollment progress without provisioning records or exposing secrets. HA settings show durable pairing progress after refresh, hide invalid standalone enrollment actions, block active-invitation regeneration and keep failover/failback disabled while activation is unavailable. Wrong/local-unowned endpoint validation occurs before issuing a code; a failed listener bind cancels only the exact undelivered invitation.
- Verification (Node 24.24.0): broader HA + join route/UI suite 164 passed, 4 skipped; later focused rerun with final bind-failure and UI changes 11 passed. Typecheck passed; targeted ESLint had no errors (complexity/length warnings remain). Docker/PostgreSQL not available; no live database or Docker activation, full repository regression, or build performed in this checkpoint. No push or upstream change. Earlier staged work preserved.
- Remaining critical work: mutually authenticated native preflight transport and approvals, durable signed admission/ack reconciliation, ownership fencing and role-managed background jobs, quiescent checkpoint and actual recoverable data activation/failback. Do not enable promotion merely to unblock the lab.

### WSL enrollment usability
- Show active invitation progress after reload; copy the one-time code when available, cancel an unused invitation through an elevated, exact-ID API. Cancellation rejects a claimed invitation atomically and never removes a member. Disable duplicate clicks including during elevation/refresh. Quicker status polling while a code is active.
- Pending/claimed peer state still requires signed admission and reconciliation. A full disconnect needs a fenced, coordinated removal workflow; the unused-code control must not be used as a substitute.

### Docker build and shared network-mount watcher repair
- Traced repeated build-time `files_network_shares` queries to six API modules starting a background watcher during module import. Removed import-time starts and register the watcher during runtime startup only, skip instrumentation during production builds, guard each watcher tick and remount against current HA writer authority, and catch failed database lookups so the next tick can retry. This does not fence an already-running mount or complete broader role transition handling.
- Focused network storage, network routes, HA join routes and HA UI suite passed 34/34 on Node 22. Typecheck passed; changed-file ESLint zero errors, one instrumentation complexity warning. Production-style Node 22 standalone build (placeholder database, no running PostgreSQL) passed with exit 0: 189/189 pages, typecheck and server compilation passed, zero ECONNREFUSED or failed-query errors; 36 Turbopack filesystem tracing warnings remain. Docker runtime, final admission and failover remain unverified; no push.

### Primary-side interrupted admission recovery
- Record the source state revision in newly staged peer grants. An explicit approval retry can finish the exact already-staged decision after a failed membership CAS, marker advance, or trust activation, or reissue its signed receipt before acknowledgment. Fresh evidence must match the approved plan and exact peer certificate. Missing or unrelated markers, a different revision or roster, and legacy staged grants without the revision anchor still block; no identity deletion or general marker repair.
- Fault injection covers all three interrupted steps using reopened durable stores; mismatched certificate, plan and marker are rejected. HA + route/UI suite: 170 passed, 4 skipped on Node 22; final focused admission/trust suite: 8 passed. Typecheck and focused lint passed (existing complexity warning). This is an internal admission primitive, not a completed native enrollment transport and not production readiness. Live Docker, PostgreSQL activation, and LAN/Tailscale failover remain release gates.
- Publishing gate: mandatory full-repository pre-commit run reported a storage-space-analyzer UI test failure; that unchanged test passed when rerun independently on Node 22. A clean complete regression and remote push have not been verified. Do not bypass the hooks or label this production-ready.

### Dependency and Docker context security
- Reproduced the five reported npm advisories with the original lockfile (minimatch, node-forge, parse5, semver and tar). Applied compatible lockfile-only audit fixes without `--force`; migrated legacy xterm, fit and web-links to maintained scoped packages and updated corresponding imports/styles and tests. Full and production-only npm audits now report 0 known vulnerabilities. Drizzle Kit still transitively depends on deprecated @esbuild-kit packages even in its current stable release; do not replace the migration tool with an unsupported alias merely to silence warnings.
- Exclude root `.env`, `.env.*` (including `.env.ha-lab`), and local environment files from Git and the Docker build context, retaining `.env.example`. Previous lab images may have included a local environment file during the build; do not publish old lab images or caches. This is not evidence that a secret was externally exposed.
- An isolated checkout with the staged primary admission recovery snapshot plus these dependency changes passed clean npm ci (803 packages), typecheck, focused lint (0 errors, three existing terminal complexity/length warnings), 210/210 focused tests (55 files) with real disposable PostgreSQL 17.12 and 1/1 update integration. No Docker daemon is available here. Production-style standalone build with the updated dependencies passed (exit 0, 189/189 pages, no failed-query/ECONNREFUSED errors, 36 existing Turbopack warnings). Full repo regression, real Docker and multi-host HA release gates remain.

### Consolidated installation and build repair
- Recovered and consolidated the staged development checkpoint, retained explicit fail-closed promotion and role protections, and added a provisional signed preflight exchange over pinned mTLS with elevated read-only review endpoints. This is not yet a complete admission or disconnect workflow. Four new channel/route checks passed on Node 22.
- Fresh lockfile audit identified two additional high-severity packages; compatible lockfile-only updates and a clean npm ci succeeded. Full and production-only npm audits both returned zero known vulnerabilities. The upstream Drizzle migration development tool retains two transitive deprecation notices; those are not unresolved npm advisories.
- Selected the runtime host/configured-data filesystem call sites that Turbopack had interpreted as deploy-time project assets and explicitly marked those dynamic inputs as runtime-only. No filesystem authorization or path-validation checks were removed.
- Added an isolated two-node Compose enrollment lab, with a one-command Buildx/local build, optional pull of a verified commit-specific GHCR image, generated per-node database credentials, separate named volumes and loopback-only HTTP ports. The branch-only workflow gates image publishing on npm audit, lint/typecheck, regression/HA PostgreSQL tests, image scanning and a disposable installation smoke test. No stable/latest or upstream release tags.
- Release gates remain: live enrollment approval and coordinated detach; genuine fencing/ownership proof; consistent real workload and file/DB activation including restart/failback; real LAN/Tailscale and independent host testing; measured resource overhead and maintainer approval. Until completed, the branch and test images are experimental, not production-ready.
- Consolidated standalone build (Node 22.24.0, placeholder DB, no PostgreSQL service) exited 0: all 190 pages generated, typecheck and server compilation passed, zero dynamic-filesystem tracing warnings and zero failed-query/ECONNREFUSED errors. The standalone tree measured 83 MiB in this workspace versus 131 MiB in the prior dependency-test snapshot; the final Docker image size is not measured. Docker is unavailable in this executor, so runtime installation smoke tests still need CI or the user's WSL lab.

## Phase 16 — independent re-verification + real two-node test (2026-12-30)
- Audit finding: previous "code-complete/wired" claim was overstated. Admission approval, preflight collection, simple config save, recipient-offer listener, checkpoint activation (DB swap/files/ingress), and peer ownership verification existed as primitives but had no production caller; dataset listeners bound the peer's host; a promoted multi-member primary could never become writer. Docs/HA.md could not be followed end-to-end. All corrected below; automatic failover remains disabled, two-host H-tests remain pending, NOT production-ready.
- Wiring added: elevated POST /api/v1/settings/ha/admission (build-evidence/approve/accept/acknowledge/discard-pending), POST /preflight, POST /config (simple form, server-computed plan/layout digests, staging dirs created private); Settings HA setup panel (endpoints, roots, JSON evidence/receipt transfer); control listener also serves /ha/v1/status + /ha/v1/recipient-offer with local admission policy (plan digest + previous checkpoint = local journal head); localEndpoint config (dataset listeners bind local host, ports local+1..); per-checkpoint staging subdirs + real capacity check; activation adapter (journal-committed digest check, idempotent, file-tree rename swap preserving `<live>.pre-ha-*` with rollback, DB rename swap via maintenance connection + stage marker, ingress activation, restart-policy app start); ownership verifier registry + grant-verified ownership until reboot, then peer probe (peer agrees local is primary, same generation, peer not primary); reverse replication to quarantined-committed former primary + reconcile to standby; checkpoint-status previous-digest for reverse sync; instrumentation gates three more shared starters; HA.md rewritten with exact setup order and caveats (two nodes wired only, enabling HA blocks shared writers until verified primary, standby general API mutations not all HA-guarded, omitted dataset not replicated).
- Bugs found by the real test and fixed: handoff-grant generation check rejected valid grants; quarantined source could not be trusted/status-probed (primaryNodeId null, generation skew during handoff); serve bound peer host; inventory filesystemId mismatch (mountinfo device vs stat dev_t) and capacity check demanded full spool cap free; preflight rejected btrfs/zfs/f2fs/ext2/3, unknown inodes blocked, source DB bytes used 8 GiB bundle cap (~18 GB required); non-root ownership probe always false; pg pools without error handlers crashed process when DB rename terminated backends.
- Real two-node e2e (opt-in `two-node-e2e.integration.test.ts`, HOMEIO_HA_E2E_PG_ADMIN_URL): two Node processes, separate state/identity/secrets, separate PostgreSQL databases (one embedded server), separate files roots, pinned mTLS loopback. Passed 1/1: create → join code (wrong + replay rejected) → claim → config → preflight → admission → standby switchover rejected → sync staged-not-live → switchover (DB swap, files, node-local settings preserved, old primary quarantined) → new writes → reverse sync reconcile → failback with new data. Not proven: second host, LAN/Tailscale, Docker, Cloudflare, power loss.
- Re-verification counts (Node 22.24.0): HA suite 142 passed/4 skipped (36 files passed, 2 skipped); fault-injection+UI 12/12; real PG opt-in 7/7; two-node e2e 1/1; targeted ESLint 0 errors/3 warnings; typecheck clean. Full regression + production build recorded in HA-TEST-MATRIX.md.

## Phase 17 — bug-report fixes + distinct-address two-node test (2026-12-30)
- External review claims verified: (1) bind-peer-IP was real, fixed Phase 16 (localEndpoint); private-endpoint now allows 127/8 so the e2e uses distinct 127.0.0.1 (A) vs 127.0.0.2 (B) addresses — a peer-bind regression fails as on two machines. (2) quiesceWorkloads queued async stop operations and returned immediately — REAL, fixed: lifecycleAndWait polls getStoreOperation to terminal success (10-min timeout, error/timeout fail closed) and re-verifies no app still running before capture; startWorkloads waits likewise. (3) post-isolation failure had no retry — REAL, fixed: resumeManualSwitchover re-issues the signed grant from checkpointed stage (or recovers the digest from the peer's authenticated journal head if crash hit between isolation and checkpoint-recorded), verified ack still required, never un-quarantines; runHaSwitchover auto-resumes an isolated/checkpointed operation. (4) abort/resume did not restore Cloudflare — REAL, fixed: quiesce records tunnelWasActive, resumeWorkloads restarts apps then reactivates tunnel from local config. (5) joining/activation gaps were real pre-Phase-16, wired there (admission/preflight APIs, activation adapter).
- Regression tests: recovery.test.ts (post-isolation grant-delivery failure -> resume completes, target primary, source quarantined-committed; waitForStoreOperation polls queued->running->success, fails closed on error/timeout/missing).
- Real two-node e2e re-run 2026-12-30 (two processes, distinct loopback addresses, separate state/identity, separate PostgreSQL databases on disposable embedded PG 19, real files, pinned mTLS): PASS 1/1. HA suite with e2e + real-PG opt-in enabled: 149 passed / 0 failed / 0 skipped (39 files). Note: sandbox taint xattrs block inventory outside /tmp; e2e root must be a tmpfs under /tmp with >=2G (preflight requires ~1.1G) — environment constraint, not a product bug; inventory correctly rejects xattr-bearing files.
- Still NOT production-ready: two-host LAN/Tailscale, Docker restart fencing, Cloudflare on hardware, power loss, maintainer mockup/PR remain.

## Phase 18 — merge reconciliation with remote enrollment hardening (2026-12-30)
- Remote branch advanced to 412ef2b (9ad9f77 consolidate installation/enrollment/build hardening + 412ef2b fresh-enrollment identity refresh) while local 734ba82 held Phase 16/17 fixes. Cherry-picked both remote commits onto local; 7 conflicted files resolved semantically preserving both lines (adapters: local bind + quiesce/tunnel + remote staging/capacity; service/pairing: enrollment refresh + resume; runtime: transition invalidation + ownership probe; preflight route: collect + admission exchange; UI: guided flow + enrollment changes; docs: both phase entries).
- Merge-integration fixes found by re-running the two-node e2e: duplicate same-node claim is now an idempotent local ack (remote design; invitation still single-use on primary) so e2e expectation updated; runHaSyncNow now fences managed writers (quiesce-wait -> capture -> resume incl. tunnel) instead of refusing file datasets outright, and refreshes runtime ownership before deciding; quiesce fails closed on tunnel-status error only when a tunnel is configured.
- Verification (Node 22.24.0, disposable embedded PG, distinct 127.0.0.1/127.0.0.2 e2e): two-node e2e PASS 1/1; HA+UI+API suite 188 passed/0 failed (50 files); full regression 2,581 passed/0 failed (461 files); typecheck clean; lint 0 errors (229 warnings); production build exit 0.
- Still NOT production-ready: two-host LAN/Tailscale, Docker restart fencing, Cloudflare on hardware, power loss, maintainer mockup/PR remain. Automatic failover stays disabled.
### Packaged runtime and interrupted admission repair
- The branch CI passed compilation, regression, audit and image scanning but its disposable standby exited before enrollment. Reproduced a missing runtime dependency independently: standalone output omitted the local server-only package linked by the production installation. Copy that package explicitly and check runtime dependency resolution during image assembly.
- Probe PostgreSQL over TCP (not its temporary initialization socket), wait for a bounded successful SQL connection before starting migrations, and preserve immediate failure on permanent configuration errors. Capture failed lab container logs and status before teardown, redact database connection URLs, and discover the actual loopback ports assigned by Compose.
- Permit restart reconciliation of the exact durably accepted signed admission receipt after its delivery deadline, including the acknowledgment for the matching active grant and source membership. Expired first-use receipts, altered receipts and nonmatching grants remain rejected. The UI explicitly identifies pairing as experimental and activation as unavailable.
- Clean production-only npm installation and a reconstructed standalone runtime on Linux with two isolated PostgreSQL 17 databases passed delayed database startup, registration, signed TLS pairing/cancellation, idempotent claims and restart persistence. The reconstructed runtime is not an Alpine Docker image; the fixed Docker workflow must still pass. Focused startup/UI and admission/trust regression: 21 tests passed. The remaining real workload activation, fencing, coordinated detach and multi-host failover/failback gates above are unchanged.

## Seamless setup checkpoint (2026-12-31)

- Automated setup over pinned mTLS setup channel: standby consents at join
  (IP + code only), primary one-tap approve runs auto-config, both
  preflights, evidence assessment, signed admission receipt/ack, dynamic
  control listeners. No JSON carry-over, no extra restarts. Manual Advanced
  flow retained. Blocked preflight admits nothing and is retryable.
- Minimum-spec hardware gate before join (CPU/RAM/storage/inodes/arch/
  Docker/filesystem), per-item required-vs-actual in UI and API errors.
- Leave/reset in every state (archive, never delete app data), cancel
  pending peer, remove member with trust revocation, dual-primary recovery.
- Logs menu (bounded audit ring, sanitized, filter/search) + diagnostics
  export (no secrets/codes/paths).
- Field-level actionable errors for config build/save, join, join-code
  role gating, Docker-socket ENOENT explained (DinD per node, never shared
  host socket). Config hydration from saved config + defaults prefill.
- Lab compose: Docker-in-Docker sidecar per node, static IPs
  172.28.0.5/.6, distinct session cookie names per node (browsers ignore
  ports), volume names preserved for migration.
- DBus helper: exponential backoff to 5 min, one warning per 5 min.
- Dockerfile: BuildKit cache mounts (npm/Next/apk), deps layers keyed on
  package files, apk upgrade opt-in with base-refresh strategy.
- Evidence: two-node e2e (real PG/mTLS/files) passes the automated
  IP+code flow incl. sync/failover/reverse-sync/failback; HA suite, UI
  tests, typecheck, lint (0 errors), production build, npm audit
  (0 vulnerabilities) run before push. Docker daemon unavailable in the
  dev VM, so lab compose is YAML-validated only; two-host/Docker
  acceptance remains for Albin's lab.

## Code cleanup audit (2026-12-30, no behavior change)
- Removed dead code with zero callers repo-wide (incl. tests): service
  `cancelHaInvitation` (superseded by `cancelUnusedHaInvitation` /
  `cancelHaPendingPeer`), adapters `resumeWorkloads` (weaker duplicate of
  fail-closed `startWorkloads(snapshot, signal)`, which the coordinator
  resume port uses — tunnel restore still happens there), materialize
  `publishMaterializedTree` (activation adapter does its own fenced swap).
  Removed unused `HaActionError` import in setup-auto route. Historical
  entries above naming the removed functions describe the code as it was
  then.
- `.gitignore` gained the test-artifact rules `.dockerignore` already had
  (test-results/, playwright-report/, .turbo/, tmp/, *.log, ha-*.png,
  reset-*); `.dockerignore` gained .vscode and .husky/_.
- Docs: HA.md failover section no longer labelled "(planned)" (implemented,
  loopback-proven, two-host unproven); HA-TEST-MATRIX counts refreshed.
- Verification (Node 22.24.0): HA+UI+API suite identical before/after —
  51 files passed/3 skipped, 198 tests passed/5 skipped (opt-in PG/e2e not
  rerun); typecheck clean; targeted ESLint 132 files, 0 errors, 9
  complexity/max-lines warnings. No build run, nothing committed by the
  audit itself.

## Phase 19 — audit blockers + stale-subnet auto-setup (2026-12-31)
- WSL live: Approve & finish conflicted (haCode=conflict) with stale saved
  peer 172.18.0.4 after DinD subnet moved to 172.28.0.5/.6, no UI reason.
  Fix: step 2 always shows standby IP/port (prefilled from saved config,
  editable even after consent); admin address wins, successful pinned
  prepare rewrites pending record + saved config on both nodes; standby
  join intent endpoint reconciles to primary's current endpoint after
  pinned auth+consent; every auto-setup stage failure surfaces exact
  stage+code+next step in UI (field-flagged peerHost).
- Tour overlay suppressed while Settings visible (deferred, not dismissed);
  HA field errors render inline+summary, preserved/cleared per action.
- Checkpoint interval defaults to scheduled 15 min for new configs
  (explicit manual opt-out preserved); incremental checkpoint economics.
- Docker restart-policy resurrection fencing; external bind/DB
  dependencies block admission/sync with plain reasons.
- Verification: typecheck clean; HA+UI+API 255 passed/5 skipped.
  GUI live, 10x, full regression, two-host/WSL/PR remain.

## Phase 20 — fresh-lab Approve root cause + GUI replica pass (2026-12-31)
- Fresh clean lab Approve conflict root-caused by exact GUI replica:
  preflight measurement counted Homeio's own `.Shared`/`.Network` views
  as skipped mounts, so every fresh files root blocked admission with a
  generic conflict. Views are now excluded by design in the storage
  scanner and the Python inventory; real nested mounts still block.
- Sync blockers found by the same replica, all fixed: Docker-absent
  native installs no longer fail restart-policy fencing; setgid/sticky
  directory modes replicate (setuid/setgid files still blocked);
  btrfs-style unknown inode availability warns instead of blocking
  receive capacity; local-record lock contention retries instead of
  failing busy under status-poll + peer-probe concurrency; ownership
  probe retries briefly after admission; materialize root chown uses
  the held descriptor (O_NOFOLLOW on /proc/self/fd was ELOOP).
- UX simplification: 3 steps (Create or join → Approve → Sync &
  failover), expert manual config collapsed, peer discovery
  (LAN /24 HA-port scan + Tailscale peers, identity still pinned by
  join code), own IP auto-detect, bottom toast for every HA
  error/success (errors persistent until dismissed), actionable
  invalid-join-code and sync-ownership messages.
- GUI replica (two production-build nodes, distinct loopback IPs,
  separate PostgreSQL DBs, GUI clicks): create cluster → join code →
  IP+code join with consent → Approve (members 2, generation 2) →
  Sync finished verified checkpoint → Fail over (old primary
  quarantined gen 4, standby primary healthy) → Fail back (A primary
  gen 6 healthy, B quarantined committed). Screenshots
  ha-guilive2-* in the goal files. Register/onboarding were seeded
  via API/SQL in the VM rig (system-preferences wizard blocker);
  every HA step was GUI.
- Remaining: Albin WSL DinD retest, two-host LAN/Tailscale hardware,
  maintainer mockup/PR. Not production-ready until those pass.

## Phase 21 — backup-computer fixes after WSL Approve (2026-12-31)
- App changes on the backup computer no longer fail generically.
  `HaRoleError` carries `statusCode`; install/redeploy/uninstall/update,
  custom install, start/restart, settings and check-updates surface the
  exact plain message, including the saved main-computer address when
  known and never inventing one.
- Automatic copied folders: fresh setup copies database, files, app
  stacks (compose + `.env`) and app data with no manual folder config.
  Nested folders are covered by the outer dataset (lab app data inside
  files; stacks separate at `/stacks`), so Memos compose is inside the
  copied set. An already-approved database+files pair upgrades its saved
  setup in place on load/save on both computers without re-join; approval
  plan/layout digests are unchanged and the receiver checks the copied
  set against its upgraded set. Checks/admission use the same roots.
- Switching into mounted folders (`/DATA`, `/stacks`) now swaps contents
  in place under reserved names instead of renaming a mount point;
  kept-aside trees are excluded from inventory/storage accounting.
- HA API routes return exact plain reasons for known/safe failures; the
  bottom toast shows the server message verbatim. Unknown failures stay
  operation-specific without leaking raw paths/secrets.
- One Docker endpoint resolver (`DOCKER_HOST` tcp/unix, then socket) is
  used by engine, list/stats/info, logs, image pulls and watchdog.
  Docker-unreachable polling and absent host tools (`pg_dump`, `psql`,
  `systemd-run`, network helper) warn once with periodic summaries or
  quiet cached probes instead of per-poll ERROR spam.
- Plain language everywhere user-visible: Settings → Backup computer,
  main/backup computer, joining/approval, checks, saved copy, copy latest
  data, switch/switch back, paused for safety, setup version. Expert plan
  code remains behind Expert with an explanation. Internal APIs unchanged.
- Real-app dataset simulation (not live containers): Immich, Nextcloud,
  Vaultwarden, Jellyfin, Open WebUI, MySpeed, AnythingLLM and Memos
  layouts through inventory, incremental transfer and materialize;
  compose/settings/data/files included, unchanged reused, changed
  recopied, deletions dropped.
- Verification: targeted HA/API/UI/Docker/logging/platform/install suite
  67 files passed, 3 skipped; 310 tests passed, 5 skipped. Typecheck and
  changed-file lint are run before handoff. Parent still owns GUI replica,
  screenshots and push; Albin WSL retest and two-host hardware remain.
  Not production-ready.

## Phase 22 — WSL copy database-bundle-conflict (2026-12-31)

- Root cause found by GUI replica with lab-like rows: restore checked app
  compose/photo paths in the backup's live folders, but copied folders are
  in staging until switching publishes them, so the first copy with an app
  failed (`database-restore-conflict`, stage `table:app_stacks`). App paths
  now map onto this computer's stacks/app-data folders; activation verifies
  the published compose file before starting apps.
- DB bundle capture/restore now reports safe stage detail
  (`stage=table:<name>; reason=...`, no row data/secrets). Large legitimate
  rows (task output, notification, desktop icon, compose/env) chunk-seal up
  to 4 MiB instead of blocking at 64 KiB. Transient app install/update
  status settles instead of blocking. Pending (not enabled) TOTP enrollment
  is stripped, enabled TOTP still exact. Node-local `.session-secret` is
  excluded from replication and preserved on publish.
- Copy percent is real per chunk on sender and receiver (was 0% -> 100%);
  progress labels, latest-copy time from the activity log, backup-side
  early-failure log entries, and professional log wording
  (pair version, Finished/Started, no raw reason/hash).
- GUI replica (fresh, fake Docker DinD-like, lab-like DB rows seeded and
  disclosed): create/join/Approve/install Memos/backup install blocked/
  copy with live %/logs both/phone — see run log. Switch/switch-back and
  interrupted-copy rerun in progress at push time. Not production-ready:
  WSL DinD retest, clean 10x, full regression, real-apps live, two-host
  hardware/power-loss/partition/Cloudflare, maintainer mockup/PR remain.

## Phase 23 — seamless session, everything replicated, live apply (2026-12-31)

- Albin WSL: copy 100% (18.0 MB, 492/492), switch and switchback both
  worked (pair version 6); only catch was sign-out/lock after failover,
  then Memos missing from Your apps on backup, interval/backup-copy
  requests, and copied data not visible on the backup before switch.
- Session continuity: live session rows travel sealed in the checkpoint
  (id/account/expiry/lock only); a second cookie signed by the issuing
  computer's Ed25519 identity verifies against the pinned pairing
  certificate — no session secret is copied. Each computer's own live
  sessions are also preserved across the database swap (same username,
  password-change revocation still wins), so a different IP address for
  the backup computer does not sign the operator out either.
- Automatic copying: default 2 minutes (old 15-minute default migrates
  once, explicit Off kept), presets 1/2/5/15/30/Off plus custom 1–60
  with plain validation, applied immediately on both computers, next
  copy time shown on both. Backup computer Copy button asks the main
  computer over the authenticated paired connection; switching stays
  manual and main-only.
- Everything replicated: app install/update/settings/delete (registry,
  compose, env), app data, Homeio settings incl. scheduled tasks and
  app restart rules, exact Docker images (exported, hash-checked,
  loaded and ID-verified on the backup; cached by image ID so unchanged
  images are not resent; private/locally built images included), named
  Docker volumes (archived while paused, recreated on switch).
  Node-local identity/session secret/Tailscale/VPN/storage root/update
  channel stay local by design. Bind mounts outside copied folders,
  anonymous volumes and external DB hosts still block with exact reasons.
- Live apply: a verified copy is applied to the backup computer's live
  folders and database immediately (apps stay stopped), so Your apps
  and Files show copied apps/files before any switch. Previous
  preserved trees/database are cleaned up (first preserved copy kept).
  Receive transfer stats now report real reused vs transferred bytes
  (identical total bytes every copy was total checkpoint size, and the
  receiver added dataset totals instead of actual transfer stats).
- GUI replica run 1 (fake Docker, loopback, seeded admins disclosed):
  interval default/custom/invalid/next-copy and backup-requested copy
  PASS; switch PASS but B session FAIL (different loopback host +
  separate account id) — fixed by local-session preservation above;
  rerun in progress. Not production-ready until rerun + WSL retest +
  10x/full regression/real-apps/two-host acceptance pass.

## Phase 24 — applying progress, scheduler spacing, incremental honesty (2026-12-31)

- Albin WSL: app + folders replicate live. Copy then looked stuck
  "applying" at 100% (1.1 GB / 500 files, code-server image) for
  10 minutes, logs showed copies ~every minute at 91.1 MB / 44-56s
  while the page showed every 15 minutes.
- Root causes: applying re-hashed the image archive on prepare and on
  restore, materialize hashed every staged file twice, and no progress
  was reported during apply, so a legitimately long apply looked hung.
  The audit log also recorded total checkpoint bytes, so incremental
  copies looked like full re-sends; and a legacy 15-minute config
  re-saved through setup could be stamped as a deliberate choice,
  defeating the 2-minute migration.
- Fixes: apply reports real per-dataset bytes/files with a heartbeat
  and a size-scaled deadline (30 min + 1 MB/s, max 4 h, exact
  apply-timeout reason); materialize hashes once while copying;
  image archives are reused without re-hash (checkpoint inventory +
  restore-before-load still verify) and already-loaded images skip
  hash/load entirely; Docker image load has a 10-minute idle timeout
  and progress; scheduler spacing is completion-aware (an overrunning
  copy is followed by a full interval gap, never a catch-up burst);
  interval migration runs on every config save path; audit/log bytes
  are bytes actually sent, labelled "sent".
- Verification: targeted suite 62/62; HA+API+UI suite 314 passed,
  1 stale expectation fixed and rerun 6/6, 5 skipped; typecheck clean;
  changed-file lint 0 errors. GUI replica + WSL retest + two-host
  acceptance still required before production-ready claims.
