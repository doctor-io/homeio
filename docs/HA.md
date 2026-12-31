# Native high availability (manual active/passive)

Status: **development prototype, not production-ready.** Do not replace an
existing failover setup with this until the two-host acceptance tests in
`docs/HA-TEST-MATRIX.md` pass on your hardware. Keep independent backups; HA
replication is not a backup.

## Model

- Opt-in, off by default. Single-node installs are unaffected.
- Minimum two nodes for HA. Designed for additional members joining
  sequentially, but only the two-node flow is wired and tested so far.
- One authoritative writer. The standby keeps verified checkpoints and does
  not run protected apps, shared jobs, or the app Cloudflare tunnel.
- **Manual failover first.** Promotion requires a signed handoff grant from
  the current primary after quiesce + final verified checkpoint. A missing
  heartbeat never promotes a standby: automatic failover stays disabled
  until a safe fencing/quorum design exists, because a two-node cluster
  cannot distinguish a dead server from a network partition by heartbeat.
- A returning former primary is quarantined until reverse replication from
  the new active node is verified. Divergent data is preserved, never
  silently overwritten.
- LAN preferred; Tailscale/private VPN addresses are supported as literal
  private endpoints. No mandatory paid services or extra containers.

## Enable (each node)

```bash
HOMEIO_HA_ENABLED=true
HOMEIO_HA_STATE_DIR=/var/lib/homeio/ha
HOMEIO_HA_LISTEN_HOST=192.168.1.10
```

The state directory must be private (0700), node-local, and outside every
replicated and backup root. It holds node identity, cluster state, the
enrollment marker, peer trust, audit ring, checkpoint journal and staging
spools. Never copy it between nodes and never restore it from backup to
claim ownership: a clustered primary must verify ownership against a peer
after reboot, and mismatched state/marker blocks shared writers.

`HOMEIO_HA_LISTEN_HOST` is this node's own LAN/Tailscale address; the
control/status/recipient listener binds there on the configured local port
(dataset listeners use the following ports). Warning: enabling HA alone
blocks shared writers on a node until it is a verified primary (or you
disable HA again) — enable it when you are ready to create/join a cluster.

Restart Homeio, then open **Settings → High availability**.

## Isolated Docker enrollment lab

Use a checkout of the HA feature branch and Docker Compose v2. This is a
**disposable test setup**, not a production installer. It uses separate named
volumes, dynamically generated database passwords, two loopback-only web
ports (12046 and 12047), and no host Docker socket or user-data mount.

```bash
bash scripts/ha-test-lab.sh local
```

This builds the image once, using Buildx when available, starts both nodes,
their databases and a **Docker-in-Docker sidecar per node** (each node
controls only its own daemon; the host socket is never mounted), waits for
health checks, and verifies OpenSSL/Python. Node addresses are pinned
(primary 172.28.0.5, standby 172.28.0.6), so join with IP 172.28.0.5 plus
the code. Volume names are unchanged from earlier labs, so existing
identities/data survive the upgrade to the DinD layout. Each node sets a
distinct `HOMEIO_SESSION_COOKIE_NAME`: browsers ignore ports, so without
it the two nodes on 127.0.0.1:12046/12047 overwrite each other's session
cookie and sign each other out. Single-node installs keep the default
cookie name unchanged. Register an independent admin
account on each node. The lab does not connect to existing Homeio deployments.
Run `bash scripts/ha-test-lab.sh status` to inspect it or
`bash scripts/ha-test-lab.sh stop` to stop it without deleting volumes.

When the HA test-image workflow has successfully built, scanned and published
a commit-specific image, use the following instead of compiling locally (set
the image to the actual published tag or digest):

```bash
export HOMEIO_HA_TEST_IMAGE=ghcr.io/albinpraveen/homeio-ha-test:<verified-commit-sha>
bash scripts/ha-test-lab.sh pull
```

After pulling, keep the same image variable when restarting the lab. The
workflow does not publish stable/latest or upstream release tags. The smoke
test verifies installation and runtime prerequisites, not data takeover.
Neither this lab nor a successful image build proves production readiness.

## Minimum spec (checked before joining)

The join form runs a hardware check first; below spec blocks joining early
with per-item required-vs-actual reasons, never mid-setup:

- CPU: at least 2 cores, x64 or arm64, Linux.
- RAM: at least 2 GiB (4 GiB recommended).
- Free storage: at least 2 GiB free, and enough for the primary's workload
  (preflight compares against the actual dataset sizes before admission).
  At least 100,000 free inodes where the filesystem reports them.
- Docker: this node's **own** Docker daemon reachable (socket or
  `DOCKER_HOST`). Never share one host socket between both nodes — a shared
  daemon breaks fencing. The lab gives each node a Docker-in-Docker sidecar.
- Filesystem: local, persistent, case-sensitive, Unix ownership
  (ext4/xfs/btrfs), not a network share.

`HOMEIO_HA_MIN_FREE_GIB` explicitly overrides the free-storage floor.

Ports, labelled everywhere in the UI: the **web UI** port is whatever you
browse to; the **enrollment/bootstrap** listener and the **control**
listener share `HOMEIO_HA_LISTEN_PORT` (default 47821) on
`HOMEIO_HA_LISTEN_HOST`; dataset listeners use the following ports
(47822+). Endpoints are literal private IPs (LAN/Tailscale/Docker lab
subnet), so a changed Docker IP means re-entering the IP — the lab pins
static addresses (primary 172.28.0.5, standby 172.28.0.6) to avoid that.

## Create and join (7 steps, ~5 minutes)

1. Enable HA on both nodes (above) and restart each once. This is the only
   restart; listeners start dynamically after that.
2. On the current server: **Create cluster on this node** (password
   re-authentication). It becomes the single-member primary.
3. On the primary: **Create join code** (this node's IP is pre-filled).
   Copy the code — single-use, expires in 10 minutes, treat as a secret.
4. On the standby: type the **other node's IP**, paste the **join code**,
   leave "finish setup automatically" checked, press **Join cluster**.
   The hardware check runs first; below spec blocks here.
5. On the primary, the pending peer appears: press **Approve & finish
   setup automatically** (one tap). Both nodes are configured, preflight
   is collected on each, evidence is assessed, and the signed admission
   receipt/acknowledgment is exchanged over the pinned mTLS setup channel.
   If preflight blocks, the issues are listed and nothing is admitted —
   fix and retry, no need to start over.
6. Press **Sync now** for the first verified checkpoint.
7. Done. Fail over / fail back from the active node when needed.

No JSON is carried by hand in the normal flow; the manual evidence/receipt
steps remain under **Advanced** as a fallback (uncheck automatic setup at
join). Every safety check still runs in the automated flow: single-use
expiring code, elevation, certificate pinning, signed evidence, preflight
blocks. Estimated added time over a base install: about 5 minutes,
mostly the two restarts in step 1.

## Leave / reset (accidental join, dual primary)

**Leave / reset this node** is always available in Settings → High
availability (password confirm). It archives the HA records on that node
and returns it to standalone with a fresh identity; **app data, files and
database are never deleted**. A multi-member primary must fail over or
remove the other member first. If both nodes think they are active: keep
one, reset the other, then rejoin with IP + join code. The primary can
also cancel a pending peer/invitation and remove a member (trust revoked).

## Logs and diagnostics

The HA section includes a bounded event log (pairing, precheck, admission,
sync, failover, recovery) in plain language with filter/search, and an
**Export diagnostics** button producing a sanitized JSON summary (role,
generation, hardware check, event log — no secrets, codes or file paths).

## Failover / failback

Implemented and proven in the loopback two-node test, but **not yet proven
on two real hosts** (see "Not yet proven" below). Switchover sequence:
prepare → quiesce workloads and ingress →
final consistent checkpoint (encrypted DB bundle + verified file datasets)
→ standby commits checkpoint → source records isolation → signed grant →
standby promotes in two durable steps → activation → signed ack → source
records committed and stays quarantined. Failback is the same flow in
reverse after reverse replication; stale data never overwrites newer data.

If the primary is unreachable, there is **no force-promote button**.
Promotion then requires genuine fencing or independently verified isolation
proving the old primary cannot restart protected workloads.

## Checkpoints (scheduled replication)

A newly configured cluster replicates on a schedule by default: every
**15 minutes** the primary captures a checkpoint and the standby verifies
and commits it, so a failover loses at most the changes since the last
committed checkpoint. The interval is `replicationIntervalMinutes` in the
saved HA config (5 minutes to 24 hours); setting it to `null` (advanced
config) is an explicit manual-only opt-out and is preserved across setup
re-runs. Clusters configured before this default existed were saved with
`null`, which is indistinguishable from a chosen opt-out, so they stay
manual-only until an interval is set — they are not silently switched to
scheduled replication. The scheduler starts at boot from the saved config
and only ticks on the verified primary, so a newly saved interval takes
effect on the next restart; **Sync now** always works immediately.

Checkpoints are **incremental**. The standby uploads its previous committed
checkpoint manifest, the primary merge-joins it against the new manifest,
and unchanged files (same path, size and SHA-256) are not sent again: the
standby copies them locally from its previous verified staging and
hash-verifies every copied byte against the new signed manifest. Only
changed/new file bytes cross the network (the encrypted database bundle
changes every checkpoint and is always sent). A missing or corrupt
previous manifest/object fails the checkpoint closed — it never silently
falls back or reuses unverified bytes. The one exception is version skew:
a peer too old to understand incremental transfer gets a plain full
transfer instead. Reuse saves network transfer and primary disk reads; the
standby still writes a full local copy of each checkpoint, so standby disk
usage per retained checkpoint is unchanged.

**Apps-down window.** During a sync (scheduled or manual) protected apps
are quiesced from capture until the standby commits the checkpoint, then
resumed. Capture inventories and hashes the whole file tree (rate-limited,
so large trees dominate the window), and the transfer phase then moves only
changed bytes plus the database bundle; the standby's database
stage-restore also happens inside the window. Each replication records its
total duration in the HA audit log, and sync results report capture vs
transfer time and reused vs transferred bytes, so the window is measurable
rather than guessed. Resuming apps between capture and transfer is not
done yet: serve reads changed files from the live tree the signed manifest
describes, so writers must stay fenced until the standby commits (a future
snapshot-copy capture could shorten the window to capture time, at the
cost of primary spool space equal to the dataset). With a 15-minute
interval and a tree whose capture takes longer than that, ticks never
overlap — the next sync simply starts after the previous one finishes, and
apps are down for a large fraction of the time; raise the interval for
very large file trees.

## Safety behaviour

- Standby/quarantined/unverified nodes: shared-writer startup services
  (scheduled tasks, auto-update, health restarts, photo workers, backup,
  shares, catalog sync, telemetry, VPN, remote access, certificate renewal)
  do not start, and the app-lifecycle (except stop) and Cloudflare tunnel
  activation chokepoints refuse. Node-local management and metrics keep
  running. General settings/file API mutations on a standby are not all
  HA-guarded yet — do not use a standby as a second writer.
- Incomplete or unverified checkpoints are never activated. The database
  restores into an isolated staging database first.
- Node identities, session secrets and active sessions are never replicated.
  Account/TOTP/integration secrets are re-encrypted with the destination
  node's own keys.
- Unsupported file metadata/schema members block replication. A dataset
  omitted from configuration is not replicated, and app-internal database
  consistency is only covered for datasets you configure as quiesced.

## Recovery

- Interrupted operation: shared writers stay blocked. Do not delete state,
  marker, journal or staged data; reconcile from the audit ring and
  `docs/HA-PROGRESS.md`, or complete the handoff.
- Failed checkpoint: pending journal and staged bytes are retained for
  inspection; **Discard pending checkpoint** in the setup panel is the
  explicit operator action and never touches committed history or bytes.
- Divergent former primary: preserved for manual recovery; reverse-sync
  from the authoritative node before any failback.

## Not yet proven

Two-host LAN/Tailscale, Docker restart-policy fencing on real hosts, power
failure at each handoff stage, app-specific consistency (Nextcloud, Immich,
Vaultwarden, Jellyfin, Open WebUI, MySpeed), resource overhead benchmarks,
and maintainer UI mockup approval for an upstream PR. See the acceptance
matrix in `docs/HA-TEST-MATRIX.md` (H items are the exact two-host steps).

## Build times (Docker and native Linux)

Budget: HA adds at most ~5 minutes over the original build; warm
source-only rebuilds should take minutes, not tens.

- Dockerfile: BuildKit cache mounts for npm, Next.js and apk; dependency
  layers keyed only on package files, so source changes never reinstall;
  `apk upgrade` is opt-in (`--build-arg APK_UPGRADE=1`) because it busts
  the runner cache every build — refresh the base instead
  (`docker pull node:22-alpine`) and keep the docker-cli version pin.
- Build once, reuse everywhere: `docker buildx build -t homeio-ha-lab:ha-test .`
  then both lab nodes use that tag; or export/share the image
  (`docker save homeio-ha-lab:ha-test | gzip > homeio-ha.tar.gz`,
  `docker load` on the other machine) instead of rebuilding per node.
- Native: `npm ci` (cached by npm; `--offline`/`--prefer-offline` with a
  warm cache or local registry mirror), then `npm run build`. Typecheck
  and lint are separate gates (`npm run typecheck`, `npm run lint`) — run
  them in CI, not duplicated inside every build. Next.js incremental
  cache lives in `.next/cache`; keep it between builds.
- Measure on your machine:
  `time docker buildx build -t homeio-ha-lab:ha-test .` (cold, then warm
  after a source-only change) and `time npm run build` (warm).
