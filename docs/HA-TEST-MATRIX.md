# HA test matrix — coverage classification

Classification key: **A** automated test exists and was run passing (file named) ·
**N** newly added in the implementation session and run passing · **H** only
testable on Albin's two hosts (listed below) · **B** blocked / not applicable
with reason.

## Automated coverage — independent re-verification (2026-12-30, counts refreshed 2026-12-30 cleanup audit)

Node 22.24.0. An audit found the previous "wired" claims overstated (admission,
preflight, config, recipient-offer, activation and ownership verification had
no production caller); those seams were wired and then proven by a real
two-node test (below) before these counts were recorded.

- HA suite: `npm run test -- lib/server/modules/ha/__tests__`
  → **46 files passed, 3 skipped; 176 passed, 5 skipped** (opt-in real PG +
  opt-in two-node e2e; cleanup-audit rerun, Node 22.24.0). HA suite +
  Settings UI + HA API route tests together: 51 files passed, 3 skipped;
  198 passed, 5 skipped.
- Fault injection + Settings UI: **24/24 passed**
  (`fault-injection.test.ts` 12 incl. failback, `ha-section.test.tsx` 12).
- Real PostgreSQL (disposable embedded PG, loopback, dedicated `ha_test`
  role): `database-inventory.integration.test.ts` **2/2** +
  `user-data-adapter.test.ts` **5/5**.
- **Real two-node end-to-end** (`two-node-e2e.integration.test.ts`, opt-in
  `HOMEIO_HA_E2E_PG_ADMIN_URL`): **1/1 passed**. Two separate Node processes,
  separate state dirs/identities/secrets, separate PostgreSQL databases on
  one embedded server, separate files roots, pinned mTLS over loopback.
  Real flow: create cluster → join code (wrong code rejected, replay
  rejected) → claim → config → preflight → admission approve/accept/
  acknowledge → standby switchover rejected → sync (standby staged, not
  live) → manual switchover (DB rename-swap activation, files activated,
  node-local settings preserved, old primary quarantined/not writing) →
  new writes on new primary → reverse sync reconciles former primary to
  standby → failback (original primary writing again with the new data,
  peer quarantined). Simulated/absent: second physical host, LAN/Tailscale
  paths, Docker workloads, Cloudflare tunnel, power loss. This does NOT
  replace the two-host H items below.
- Targeted ESLint (HA modules, HA APIs, HA section; 132 files):
  **0 errors**, 9 warnings (complexity/max-lines only; cleanup audit
  removed the one unused-import warning).
- Typecheck (`tsc --noEmit`): clean.

## Acceptance matrix by area

| Area | Class | Evidence |
|---|---|---|
| Single-node unaffected, HA disabled = standalone | A | `runtime.test.ts` |
| Enabled unconfigured / missing state fail-closed | A | `runtime.test.ts`, `state-store.test.ts` |
| Standby shared writes blocked; multi-member primary needs peer proof | A/N | `runtime.test.ts` |
| Join code single-use, expiry, hashing | A | `join-code.test.ts`, `pairing.test.ts` |
| Provisional enrollment, approval, admission receipt/ack | A | `pairing.test.ts`, `admission-receipt.test.ts`, `join-intent.test.ts` |
| Certificate pinning, revocation, retired credentials | A | `peer-trust.test.ts`, `node-identity.test.ts`, `control-transport.test.ts` (revoked trust rejects grant) |
| mTLS bootstrap + control plane loopback | A/N | `bootstrap-transport.test.ts`, `peer-tls.test.ts`, `control-transport.test.ts` |
| Private endpoint validation (LAN/Tailscale only) | A/N | `private-path-selector.test.ts`, `fault-injection.test.ts` config |
| Preflight compatibility, space/inode budgets, overlaps | A | `preflight.test.ts`, `storage-measure.test.ts`, `managed-layout.test.ts` |
| Dataset manifest digests, tamper/corruption | A/N | `replica-manifest.test.ts`, `verified-file.test.ts`, `fault-injection.test.ts` tampered staged file |
| Dataset streaming, bounded spool/rate (no resume claim) | A | `dataset-stream.test.ts`, `replica-transport.test.ts`, `resource-budget.test.ts` |
| Checkpoint set assembly, signed receipts, journal | A/N | `checkpoint-set/receipt/journal.test.ts`, discard/replay in `fault-injection.test.ts` |
| DB catalog/schema compatibility (real PG) | A | `database-inventory.integration.test.ts` 2/2 |
| Portable account/secret transfer, re-encryption (real PG) | A | `user-data-adapter.test.ts` 5/5 |
| Manual transfer journal stages, abort rules | A/N | `manual-transfer.test.ts`, `fault-injection.test.ts` |
| Signed handoff grant, expiry, clock skew, replay, dual-primary attempt | N | `handoff.test.ts`, `fault-injection.test.ts` |
| Coordinator order quiesce→capture→serve→grant→activate | N | `coordinator.test.ts` |
| Crash/failure at each stage: capture, serve (disk-full), grant delivery, activation | N | `fault-injection.test.ts` |
| Concurrent operations rejected busy; scheduler no-overlap/non-primary skip | N | `fault-injection.test.ts` |
| Divergence classification, checkpoint retention | N | `coordinator.test.ts` |
| Materialization paths/modes/bytes, non-empty dest refused | N | `coordinator.test.ts` |
| DB activation rename swap, preservation, rollback on failure | N | `fault-injection.test.ts` (mock query; real rename = H) |
| Config validation: public endpoint, overlaps, auto-failover literal false | N | `fault-injection.test.ts` |
| Audit log integrity | A | `audit.test.ts` |
| Failback reverse handoff, former primary quarantined | N | `fault-injection.test.ts` failback |
| Settings HA section standby/disabled controls | N | `modules/settings/components/sections/__tests__/ha-section.test.tsx` |
| Enrollment marker mismatch / stale backup restore blocked | A | `enrollment-marker.test.ts`, `runtime.test.ts` ownership-required |
| Source inventory completeness blocks undercount | A | `source-inventory.test.ts`, `data-policy.test.ts` |
| Full operator flow create→join→admit→sync→switchover→reverse-sync→failback, real processes/PG/mTLS/files | N | `two-node-e2e.integration.test.ts` 1/1 (opt-in) |
| Admission/preflight/config APIs + setup UI wiring | N | exercised end-to-end via service layer in two-node e2e; route tests for join, join-code, logs, preflight (`app/api/v1/settings/ha/*/__tests__/route.test.ts`); HTTP route auth = elevated/session wrappers (not separately load-tested) |
| Ownership verification after promotion (grant + peer probe) | N | two-node e2e status `sharedWrites=true` on each new primary |

## Only testable on the two hosts (H)

1. End-to-end enrollment → admission → sync → switchover → failback between
   ThinkPad L14 and HP laptop over LAN, then over Tailscale. (Loopback
   two-process version passes in CI-style opt-in test; real hosts/paths
   still unproven.)
2. Power loss at each handoff stage (pull plug during capture/serve/grant/activate).
3. Network partition: disconnect standby mid-sync; confirm no promotion, no dual writer.
4. Docker restart-policy resurrection: reboot standby, protected apps/ingress stay stopped.
5. Cloudflare tunnel follows writer; hostname serves from new primary only.
6. Real DB rename activation against production-shaped database + app restart. (Rename-swap itself proven in two-node e2e on disposable DBs.)
7. App-specific consistency: Nextcloud/Immich/Vaultwarden/Jellyfin/Open WebUI data after failover; unsupported DB workloads blocked.
8. Disk-full on real filesystem during receive; clock skew between hosts.
9. Simultaneous reboot of both nodes; stale primary return after failover (divergence preserved).
10. Overhead benchmark: CPU/RAM/network during sync on both laptops.

## Blocked / not applicable (B)

- Automatic failover: intentionally disabled — no safe fencing/quorum in a
  two-node cluster; heartbeat-only promotion is forbidden by design.
- Upstream PR / maintainer mockup approval: blocked on maintainer (issue #139);
  not authorized in this task.
- Production homelab migration: blocked until H items pass and Albin approves
  a migration plan; existing scripts untouched.

## Seamless setup / devices matrix (2026-12-31)

Covered in this VM (automated or real capture, production build):
- Viewports: phone 390, tablet 834, desktop 1440, large 1920 screenshots
  (join-simple + wizard-done all four; other states desktop+phone),
  inspected, no blank/overflow; logs phone row layout fixed after capture.
- States: standalone HA-off, standalone ready, create cluster, join code
  issued, pending peer, precheck, configure, clustered primary, standby,
  sync in-progress, switchover confirm/in-progress, after-failover primary,
  quarantined, failback, blocked, advanced, wizard approve/done,
  join-simple IP+code, hardware pass/fail, logs populated/empty,
  leave/reset, field errors (API tests).
- Automated: two-node e2e IP+code automated setup + sync/failover/
  reverse-sync/failback; leave/reset + dual-primary recovery (service
  tests); below-spec block (hardware-check tests); LAN/Tailscale/private
  endpoint validation incl. 100.64/10, public rejected
  (private-endpoint tests); cookie coexistence (cookies tests + lab
  compose distinct names); lab compose YAML + isolation test; native
  build measured warm ~3 min in VM.
Hardware-only (Albin's lab/hosts): Docker DinD lab end-to-end, two real
hosts LAN/Tailscale, power failure, app consistency, cold Docker build
timing. No Docker daemon in the dev VM.
