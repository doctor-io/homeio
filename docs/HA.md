# Backup computer (manual switching)

Status: **development prototype, not production-ready.** Do not replace an
existing backup setup with this until the two-host acceptance tests in
`docs/HA-TEST-MATRIX.md` pass on your hardware. Keep independent backups; copying to a backup computer is not itself a backup.

## How it works

- Off by default. A single computer is unaffected.
- Two computers are paired: one **main computer** and one **backup
  computer**. Only this two-computer flow is wired and tested so far.
- Apps run and change data only on the main computer. The backup computer
  receives checked **saved copies** and keeps protected apps stopped.
- **Switching is by hand.** Press **Switch to backup computer** or **Switch
  back**. If the main computer stops answering, Homeio does not switch by
  itself. Automatic switching is off because there is no **safety lock**
  yet to prove the old main computer cannot start apps again.
- After switching, the old main computer is **paused for safety**. It can
  be used again only after the latest data has been copied back to it.
  Different data on the two computers is kept, never silently replaced.
- Home-network addresses are preferred. Tailscale/private VPN addresses
  also work. No paid service or extra container is required.

## Turn it on (each computer)

```bash
HOMEIO_HA_ENABLED=true
HOMEIO_HA_STATE_DIR=/var/lib/homeio/ha
HOMEIO_HA_LISTEN_HOST=192.168.1.10
```

The state folder must be private, only on that computer, and outside every
copied and backup folder. It holds that computer's identity, pairing
records, activity log and temporary saved copies. Never copy it between
computers and never restore it from backup to claim to be main.

`HOMEIO_HA_LISTEN_HOST` is this computer's own home-network or Tailscale
address. Warning: turning this on stops apps changing data on a computer
until it is confirmed as main (or you turn it off again). Turn it on when
you are ready to create or join.

Restart Homeio, then open **Settings → Backup computer**.

## Isolated Docker test lab

Use a checkout of the backup-computer feature branch and Docker Compose v2. This is a
**disposable test setup**, not a production installer. It uses separate named
volumes, dynamically generated database passwords, two loopback-only web
ports (12046 and 12047), and no host Docker socket or user-data mount.

```bash
bash scripts/ha-test-lab.sh local
```

This builds the image once, using Buildx when available, starts both computers,
their databases and a **separate Docker for each computer** (the host
socket is never mounted), waits for
health checks, and verifies OpenSSL/Python. Addresses are fixed
(main 172.28.0.5, backup 172.28.0.6), so join with IP 172.28.0.5 plus
the code. Volume names are unchanged from earlier labs, so existing
identities/data survive the move to separate Docker. Each computer sets a
different session cookie name; otherwise the two loopback ports sign each
other out. Register a separate admin account on each computer. The lab
does not connect to existing Homeio deployments.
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

## Minimum computer strength (checked before joining)

The join form checks the computer first. If it is too weak, joining stops
early and each failed item says what is needed and what this computer has:

- CPU: at least 2 cores, x64 or arm64, Linux.
- Memory: at least 2 GiB (4 GiB recommended).
- Free storage: at least 2 GiB, and enough for the main computer's data.
  At least 100,000 free file slots where the disk reports them.
- Docker: this computer's **own** Docker must answer, through its socket
  or `DOCKER_HOST`. Never share one Docker between both computers. The lab
  gives each computer its own Docker.
- Disk: a local Linux disk that keeps files after restart (ext4/xfs/btrfs),
  not a network share.

`HOMEIO_HA_MIN_FREE_GIB` explicitly changes the free-storage floor.

Ports: the **web page** port is whatever you browse to. The joining and
main backup-computer connections share `HOMEIO_HA_LISTEN_PORT` (default
47821) on `HOMEIO_HA_LISTEN_HOST`; copying uses the following ports
(47822+). Addresses are literal private IP addresses, so a changed Docker
address means entering the new address. The lab fixes addresses to avoid
that.

## What is copied automatically

Setup copies all of these without manual folder settings:

- the Homeio database;
- the files folder;
- the app stacks folder, including each app's compose file and `.env`;
- the app data folder.

If one folder is inside another, Homeio copies the outer folder once. For
example, in the Docker lab app data is inside files, while app stacks are
separate at `/stacks`; setup therefore copies database, files and app
stacks, and app data is already covered by files.

An already-approved pair made before automatic app folders existed is
upgraded in place when its saved setup is loaded or saved. Both computers
make the same change, so the pair gains app stacks/app data without
joining again. The approval codes both computers already agreed are left
unchanged; the receiving computer checks the copied folder set against
its own upgraded setup and refuses a mismatch instead of guessing.

Install or change apps only on the main computer. On the backup computer,
Homeio says so plainly and includes the main computer address when it is
known from saved setup. The backup computer receives the change when the
latest data is copied to it.

## Create and join (3 steps)

1. Turn Backup computer on for both computers and restart each once. This
   is the only restart; connections start by themselves after that.
2. On the current server, press **Make this the main computer** and confirm
   your password. Then press **Create join code**. Copy the code. It works
   once, expires in 10 minutes, and should be treated as a secret.
3. On the backup computer, enter the **main computer's IP address**, paste
   the **join code**, leave automatic setup checked, and press **Join as
   backup computer**. The computer check runs first.
4. On the main computer, confirm the backup computer address and press
   **Approve & finish setup automatically**. Both computers run checks and
   save setup automatically. No text has to be carried by hand. If checks
   find a problem, the exact problem is shown and nothing is approved. Fix
   it and try again; there is no need to start over.
5. Press **Copy latest data now** for the first checked saved copy.
6. Done. Switch to the backup computer or switch back from the main
   computer when needed.

Expert manual approval remains under **Expert** as a fallback. Every
safety check still runs in automatic setup: one-use expiring code,
password confirmation, identity check and blocking checks.

Errors are shown exactly in the page and bottom message. For example, if
an app uses data outside the copied folders, copying stops before anything
changes and names the app, the outside folder or compose file, and what to
move or fix. Unknown failures do not show raw internal text that could
contain secrets or private paths.

## Leave / reset

**Leave / reset this computer** is always available in Settings → Backup
computer after password confirmation. Pairing records on that computer are
put aside and it can join again with a fresh identity. **App data, files
and database are never deleted.** If both computers think they are main,
keep one, reset the other, then join again with an IP address and code.
The main computer can also cancel a waiting invitation and remove the
other computer.

## Activity log and exported details

The Backup computer page includes a short activity log (joining, checks,
approval, copying, switching and problems) in plain language with filter
and search. **Export details** downloads a cleaned summary with no
secrets, codes or file paths.

## Switch to backup / switch back

Switching is implemented and proven in the loopback two-computer test,
but **not yet proven on two real hosts**. In plain words: apps pause, the
latest data is copied and checked, the backup computer accepts it, the old
main computer is paused for safety, and only then does the backup computer
become main. Switching back runs the same steps in reverse after data has
been copied back. Older data never replaces newer data.

If the main computer cannot be reached, there is **no force-switch
button**. Switching then needs a safety lock or proof the old main
computer cannot restart apps.

When a copied folder is a Docker mount such as `/DATA` or `/stacks`,
Homeio swaps its contents in place under reserved temporary names instead
of trying to rename the mount itself. Kept-aside trees from an interrupted
switch are not copied again.

## Saved copies (scheduled copying)

New setup copies on a schedule by default: every **2 minutes**, the main
computer makes a saved copy and the backup computer checks and accepts it.
In Settings → Backup computer, **Automatic copying** offers 1, 2, 5, 15
or 30 minutes, a custom whole number from **1 to 60 minutes**, or Off
(copy by hand). Saving applies immediately on both computers — no
restart — and the page shows the latest copy and the next copy time on
both computers. Pairs saved with the old 15-minute default move to
2 minutes once; a deliberate 15 minutes chosen afterwards is kept, and
an explicit Off is never changed. Switching can lose at most changes
since the last accepted saved copy.

When a copy finishes, the backup computer applies it to its live folders
and database right away — apps stay stopped there, but its **Your apps**
and Files already show the copied apps and files before any switch.
Switching then only starts the apps and moves the tunnel. Applying a
large app image can take minutes; the progress card shows real
applying bytes/files per folder (stage "Checking / applying") instead
of sitting at 100%, and an apply that exceeds its size-scaled deadline
stops with an exact reason rather than looking stuck. Automatic copies
never overlap and never burst back-to-back: a copy that overruns its
interval is followed by a full interval gap. The activity log records
bytes actually sent, so an incremental copy does not look like a full
re-send.

**Copy latest data now** works from either computer. On the backup
computer it asks the main computer (over the authenticated paired
connection) to make the copy; the main computer still runs every safety
check, and both pages show the same live progress. **Switching stays
manual and main-computer-only** for safety — the backup computer can
never ask for a switch.

Saved copies are incremental. Unchanged files are reused from the backup
computer's previous checked saved copy and are not sent again. Changed and
new files are copied. Deleted files are absent from the new saved copy.
The database bundle changes every time and is always sent. A missing or
damaged previous saved copy stops copying safely; Homeio never guesses or
reuses unchecked bytes. An older computer that does not understand incremental
copying receives a full copy instead.

**Everything needed to run your apps is copied:** installed apps (install,
update, settings changes and deletions), compose files and settings, app
data folders, Homeio settings (including scheduled tasks and app restart
rules), the exact Docker images (exported from the main computer, checked
by hash, loaded and verified by image ID on the backup computer — so
private and locally built images work too, and switching works offline),
and named Docker volumes (archived while apps are paused and restored on
switch; files deleted on the main computer are really gone). Image
archives are cached by image ID, so an unchanged image is not sent again.
Only computer-local identity is never copied: each computer's identity,
session secret, Tailscale/VPN identity, storage root and update channel
stay its own. After upgrading Homeio, press **Copy latest data now** once
before switching, so the saved copy matches the new version.

**Apps pause while copying.** Protected apps pause from capture until the
backup computer accepts the saved copy, then resume. Checking and hashing
the whole folder tree can dominate this time on large trees; only changed
bytes then cross the network. Each copy records its total time in the
activity log. Copies never overlap. For very large trees, use a longer
interval so apps are not paused for a large fraction of the time.

## Safety behaviour

- On the backup computer, a computer paused for safety, or a computer not
  confirmed as main, protected background jobs do not start. App install,
  update, start and restart are refused with a plain main-computer
  message; stopping an app is still allowed. Computer-local management
  and metrics keep running. Not every general settings/file change is
  guarded yet, so do not use the backup computer as a second writer.
- Incomplete or unchecked saved copies are never used. The database is
  restored into a separate temporary database first.
- Computer identities and session secrets are never copied. You stay
  signed in across a switch: live sessions (id, account, expiry and lock
  state only — never the device/IP details) travel sealed inside the
  checked saved copy, and a second cookie signed by the issuing
  computer's identity lets the paired computer verify you against the
  certificate it already pinned at pairing. Signing out, locking or
  expiry still end the session everywhere it has been copied. Account
  and integration secrets are re-encrypted for the receiving computer.
- Unsupported file details or database items stop copying. App data is
  covered inside the automatically copied folders and in named Docker
  volumes (archived and restored). Bind mounts outside the copied
  folders, anonymous volumes and external database hosts block copying
  with the exact reason instead of being silently left behind.
- Every Docker client uses the same Docker address rules: `DOCKER_HOST`
  (`tcp://` or `unix://`) first, then the socket path. If Docker or a host
  tool such as `pg_dump`, `psql` or `systemd-run` is absent in Docker,
  Homeio warns once and then only gives a periodic summary instead of
  repeating the same error on every check. Real failures still error.

## Recovery

- Interrupted switching: apps stay paused. Do not delete pairing records,
  temporary saved copies or activity records. Refresh both computers and
  finish or recover switching from the activity log.
- Failed saved copy: the unfinished copy is kept for inspection.
  **Discard unfinished saved copy** in Expert is the explicit cleanup
  action and never touches finished saved copies or live data.
- Former main computer with different data: it is kept for manual
  recovery. Copy the latest data back from the current main computer
  before switching back.

## Expert words

The normal page avoids these words. They remain in Expert and internal
records, with these meanings:

- **Plan code / digest:** a code proving both computers agree exactly
  which folders are copied. Normal setup fills it automatically.
- **Dataset:** one copied folder set, such as app stacks or files.
- **Checkpoint:** a saved copy.
- **Preflight:** checks before approval or copying.
- **Admission:** approval of the backup computer.
- **Quiesce:** pause apps.
- **Fencing:** a safety lock proving the old main computer cannot run
  apps.
- **Quarantine:** paused for safety.
- **Generation:** setup version.

## Not yet proven

Two-host home-network/Tailscale use, Docker restart safety on real hosts,
power failure at each switching stage, live app consistency for Nextcloud,
Immich, Vaultwarden, Jellyfin, Open WebUI, MySpeed, AnythingLLM and Memos,
resource overhead, and maintainer approval for an upstream pull request.
Dataset-level simulations of those app layouts pass, but they do not run
live containers and do not prove app consistency. See
`docs/HA-TEST-MATRIX.md`.

## Build times (Docker and native Linux)

Budget: this adds at most about 5 minutes over the original build; warm
source-only rebuilds should take minutes, not tens.

- Dockerfile: BuildKit cache mounts for npm, Next.js and apk; dependency
  layers keyed only on package files, so source changes never reinstall;
  `apk upgrade` is opt-in (`--build-arg APK_UPGRADE=1`) because it busts
  the runner cache every build — refresh the base instead
  (`docker pull node:22-alpine`) and keep the docker-cli version pin.
- Build once, reuse everywhere: `docker buildx build -t homeio-ha-lab:ha-test .`
  then both lab computers use that tag; or export/share the image
  (`docker save homeio-ha-lab:ha-test | gzip > homeio-ha.tar.gz`,
  `docker load` on the other machine) instead of rebuilding per computer.
- Native: `npm ci` (cached by npm; `--offline`/`--prefer-offline` with a
  warm cache or local registry mirror), then `npm run build`. Typecheck
  and lint are separate checks (`npm run typecheck`, `npm run lint`) — run
  them in CI, not duplicated inside every build. Next.js incremental
  cache lives in `.next/cache`; keep it between builds.
- Measure on your machine:
  `time docker buildx build -t homeio-ha-lab:ha-test .` (cold, then warm
  after a source-only change) and `time npm run build` (warm).
