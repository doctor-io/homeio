# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

---

## [Unreleased]

### Added

- **Space by folder:** Settings › Storage shows which folders take the most room in your data. It only reads sizes. Thanks to ALBINPRAVEEN ([#157](https://github.com/doctor-io/homeio/pull/157)).
- **Boot history:** the Monitor lists when the server started and how long it ran. Script installs only. Thanks to ALBINPRAVEEN ([#158](https://github.com/doctor-io/homeio/pull/158)).
- **Services:** the Monitor lists the server's system services, with their status and logs. They are read-only unless you allow some of them on the server. Script installs only. Thanks to ALBINPRAVEEN ([#159](https://github.com/doctor-io/homeio/pull/159)).
- **Version history:** Files can keep the previous text of small text files you edit in Homeio, so you can go back. It is off until you turn it on. Thanks to ALBINPRAVEEN ([#160](https://github.com/doctor-io/homeio/pull/160)).

### Changed

- **homeio.me account:** it moved from Settings › Account and access to Settings › General, which also says what remote access gives you and lets you start the free trial.

## [2.2.0-beta.5]

This beta has everything in 2.1.6, listed below.

### Security

- Updated `axios`, used to get certificates for your own domains.

### Fixed

- **Start-up:** after a script install, each restart of the server could wait two minutes for the network before Docker, Homeio and the apps. Updating Homeio fixes it on servers already installed.
- **Stopped apps:** the store offers "Start" instead of "Open", and a click on the app's tile shows its window instead of a dead page. Thanks to K0-RR ([#138](https://github.com/doctor-io/homeio/issues/138)).
- **Apps widget:** app names no longer touch each other, and names of several words use two lines. Thanks to K0-RR ([#137](https://github.com/doctor-io/homeio/issues/137)).
- **Installing an app:** two services that share a folder now get the same one. The button no longer goes back to "Install" for a moment once the app is installed.
- **On a phone:** notifications and quick settings stay in reach, and their panel fits the screen.
- **Small screens:** the welcome tour stays on screen.
- **Sizes:** Files counts sizes like Settings and like the box of your disk, so the same disk no longer shows two different free spaces. A file can look slightly bigger than before; nothing changed on the disk.
- Homeio waits for an install or an update to finish before its own system step.

## [2.1.6] - 2026-12-28

### Security

- **Update Homeio to better protect sign-in.** Two-factor sign-in and the creation of the first account have stricter limits. This applies to both script and Docker installs. Thanks to ALBINPRAVEEN for reporting this privately.

### Fixed

- **Two-factor after moving to another server:** after restoring a backup made on another server, neither the authenticator nor the backup codes worked, and nobody could sign in. Homeio now turns two-factor off in that case, and a notification asks you to turn it on again. Thanks to ALBINPRAVEEN for reporting it.
- **Updates on a server short of memory:** an update stopped halfway could leave Homeio unable to start. It now goes back to the version that worked, or resumes on its own. Script installs only. Thanks to K0-RR ([#106](https://github.com/doctor-io/homeio/issues/106)).
- `update.sh` run by hand follows the Beta channel chosen in Settings. It used to install the latest stable version over a beta.

## [2.2.0-beta.4]

This beta has everything in 2.1.4 and 2.1.5, listed below.

The clean-up after an install that cannot start is adapted from [#129](https://github.com/doctor-io/homeio/pull/129) by jay23606.

### Security

- **Update Homeio to protect signed-in sessions.** This fix applies to both script and Docker installs. Thanks to realtasty for reporting the issue privately.
- If you run your own reverse proxy over plain HTTP, preserve the original `Host` header including the port, or forward it in `X-Forwarded-Host`.

## [2.1.5] - 2026-12-26

### Fixed

- **Sign-in behind an HTTPS address** (a tunnel or a reverse proxy): a browser whose session had ended kept going back and forth between the desktop and the sign-in page. It now gets the sign-in page. Thanks to ALBINPRAVEEN for the fix ([#134](https://github.com/doctor-io/homeio/pull/134)).
- `.env.example` and the docs give the right default folder for app data. Thanks to ytbjpnu-spec ([#126](https://github.com/doctor-io/homeio/pull/126)).

## [2.1.4] - 2026-12-26

### Security

- **Update Homeio to protect signed-in sessions.** This fix applies to both script and Docker installs. Thanks to realtasty for reporting the issue privately.
- If you run your own reverse proxy over plain HTTP, preserve the original `Host` header including the port, or forward it in `X-Forwarded-Host`.

### Fixed

- **Files:** "Unzip here" no longer replaces files that have the same name as one in the ZIP. The content now goes into its own folder, named after the ZIP, and a ZIP that fails halfway leaves nothing behind.
- **Backups:** restoring a backup no longer empties a drive or network share mounted inside `/DATA`, such as `/DATA/Movies`. Backups no longer copy those drives either, which could fill the system disk. Thanks to CounterFlow, whose question led to this one.
- **Remote access:** apps that keep a live connection open, such as Home Assistant, now work through homeio.me. On script installs they loaded, then said they could not connect. The same fix covers the other addresses that go through Homeio's sign-in.
- **Copy buttons** work when Homeio is opened over plain `http://`, and say so when the address is copied.
- Homeio no longer shows a fixed Premium price when homeio.me does not answer.

#### Updates and stability

- An update that fails or is cut off by a power loss always goes back to the version that worked.
- Homeio keeps running when Postgres restarts, when a NAS stops answering, and with several tabs open.
- A full disk no longer empties an app's compose file or the sharing settings.

#### Backup and restore

- Only one backup runs at a time. An app cannot be changed while a backup copies it, and one left stopped by a power cut starts again.
- A backup cut off while writing leaves nothing behind.
- Restoring a backup during setup no longer shows an error when the restore has started.
- A settings file now works on another server: two-factor sign-in, the backup schedule and the apps all come back.
- **Erase Homeio** now really deletes `/DATA`, backups included, on script installs. It used to leave it there. Mounted drives are kept.

#### Disks and network

- Adding a partition keeps the others, a missing drive no longer blocks the boot, and a drive remounted under a new name keeps it after a reboot.
- Apps can write to exFAT, FAT and NTFS disks, and a media folder on an exFAT disk no longer blocks an app's changes.
- Unmount and Eject no longer say a drive is free while it is in use.
- On Debian, a fixed address stays the only one. Live network events start again.

#### Files and Photos

- Sharing works on Ubuntu, where it was off by default, and on servers that came from CasaOS. An existing CasaOS share with the same name still takes precedence. Thanks to Gunduman for reporting this.
- iPhone HEIC photos, AVIF and SVG pictures and OGG files are shown.
- A cut upload no longer stops Homeio or leaves half a file, and Replace can no longer lose both folders.
- **Trash:** what you delete from another drive now stays on that drive, so deleting is immediate and needs no room on the system disk. The Trash still shows everything together. Deleting from a network share still copies to the system disk, and is refused when it would fill it. Thanks to CounterFlow for reporting this.
- A folder that has a drive mounted in it can no longer go to the Trash: the drive went with it.
- A USB drive in the sidebar opens the folder it is mounted on, and renaming that folder says why it is refused.
- An edited photo no longer shows its old version, and search finds new photos without a restart.

#### Apps and App Store

- Apps run on the server's time zone instead of UTC. An app already installed takes it at its next update or settings change. A zone set for one app still wins.
- A password with `$`, `#`, quotes or spaces now reaches the app as typed.
- Big downloads are no longer stopped after 5 minutes. An install that cannot start says why sooner and leaves nothing behind.
- Apps on `latest` or `stable` are no longer offered an older version, and updates keep these tags ([#124](https://github.com/doctor-io/homeio/issues/124)). A new major version is offered and left to you.
- Notifications give the app's name instead of its id, and a search shows the apps of that name first.
- On a phone, every section of the store and its search stay in reach.

#### Other fixes

- A long scheduled task is no longer started again every minute, schedules such as `*/15` and `1-5` run when they say, and scripts run in the Docker image.
- An app with a stopped container no longer shows "NaN MB".
- In setup, long steps scroll on a phone.

### Changed

- **Remote access:** each app's Network page has a new choice, "Who can open it through homeio.me". The Homeio sign-in stays the default. "Anyone with the address" is for phone apps that cannot show that sign-in: the app's own password then protects it, so choose a strong one. Home Assistant's Android app works with either.
- Remote access shows the €0.99 monthly lifetime founder price while places remain.

## [2.1.3] - 2026-12-23

### Security

- **Homeio's settings file is readable by root only.** On script installs, `/opt/home-server/.env` and its copies in the release backups could be read by any account on the server, including the session secret and the database password. New installs create it closed, and updating closes existing files. Docker installs were not affected. Reported privately by Adam Palmer ([CWA Security](https://cwasec.com)), thank you.

## [2.1.2] - 2026-12-23

### Security

- **Uploads can no longer leave the data folder through a symlink.** On script installs, the upload service only checked the last folder of the destination, so a signed-in upload to a folder behind a symlink was written outside `FILES_ROOT`. Every folder of the path is now checked. Docker installs were not affected. Reported privately by Ugur Celik ([ucsurf](https://uc.surf)), thank you.

## [2.1.1] - 2026-12-21

Fixes only. The features in 2.2.0-beta.1 stay on the beta channel.

### Fixed

- **Files:** an upload to another drive is checked against the free space of that drive, not of the data disk (thanks CounterFlow); uploads over 10 GB no longer hit the request size limit on script installs, and a big folder goes up in several requests.
- **Shared folders:** the first share on a server no longer fails after 15 seconds, and sharing a drive with many files answers right away while write access is set in the background.
- **Updates keep the port chosen at install.** Without `HOMEIO_PUBLIC_PORT`, an update moved Homeio back to port 80 (thanks cassi_confused).
- **An update cut off by a restart** finishes at the next boot ([#106](https://github.com/doctor-io/homeio/issues/106)).
- Apps behind the Homeio sign-in get the visitor's real address.
- Red buttons, tags and notes in Settings are red again.

## [2.1.0] - 2026-12-14

Gathers 2.0.10-beta.1 and the four 2.1.0 betas. Thanks CameronUK, ArcadeA, Z7r1k3, Cjdavidson, Rishikesh Anand and Lucas Romano.

### Added

- **Shared folders sign in with the Homeio account** and can be written to over SMB. Windows is asked for the login instead of a guest logon (`map to guest = Never`); anonymous guests still read.
- **Upload a whole folder in Files** ([#102](https://github.com/doctor-io/homeio/issues/102)), from the menu or by dropping it.
- **Choose the Linux account the Terminal opens as** ([#103](https://github.com/doctor-io/homeio/issues/103)).
- **Lock and sign out** from the power menu, Settings › Power and the lock screen.
- **Android app 0.1.6** attached to the release as `homeio.apk`.
- The icon is back in an app's Settings; custom apps take their icon from a plain `icon` label; the Compose editor can be resized from its corner.

### Changed

- **Remote access costs €1.99 a month or €19 a year** after the 30-day trial; the price comes from homeio.me.
- Versions now follow commit types (feat → minor, fix → patch) instead of a patch per commit.

### Fixed

- **Shared folders reach Windows again** on Debian 12 and come back after a reboot; a taken share name gets a suffix.
- **Files:** names that are not Latin-1 download and zip; Docker uploads keep UTF-8 names and never overwrite; a dropped video request no longer crashes the server; the selection bar comes up only from an item's check.
- **Photos:** videos get their date, place and thumbnail; the first scan shows up without reopening the app.
- Custom apps with their own `name:` are found again; an expired session goes back to sign-in; the launcher is solid when transparency is reduced; demo mode skips setup and Remote access.
- **Install script** restarts services on reinstall and keeps `HOMEIO_REPO_URL`. tar 8 replaces tar 7, TypeScript 7 (thanks Lucas Romano, [#96](https://github.com/doctor-io/homeio/pull/96)), docker-cli 29.10.2 in the image.

## [2.0.0] - 2026-12-10

A new interface on top of everything you already run: remote access with your own `name.homeio.me` address, Photos, virtual machines, the Homeio Store, assistants that act when you allow it, and a first-run wizard. Your apps, files and settings carry over. 1.11 was never published, so its changes (below) reach users in this release.

### Added

- **Remote access at `name.homeio.me`**, from the first-run wizard or Settings → Network: HTTPS and nothing to set up on the router, each app on its own address. The homeio.me account signs in with an email code. Free for 30 days, then €4.99 a month or €39 a year (the first 100 subscribers keep €29 a year); managed at homeio.me/account.
- **Photos:** a Photos app indexed from your Pictures folder, with albums, a map with place names, faces and search by content, all on your server and offline.
- **Machines:** virtual machines on your server, Home Assistant OS in a few clicks, USB sticks passed through, each with its own address on your network.
- **The Homeio app for Android**, attached to this release as `homeio.apk`: your server at home or through Remote access, photo backup, alerts. Requires Homeio 2.0.
- **Updating from 1.12:** after Update now, Homeio finishes the system part by itself (web server, virtual machine tools) and shows a short *Welcome to 2.0* that skips what 1.12 already set.
- **New interface.** Desktop shell, one lock and sign-in screen, light and dark; Files, App Store, app windows, Monitor, Terminal, Settings and the system tools redrawn; windows snap and split; a window that crashes offers a reload while the rest of the desktop keeps running.
- **First-run wizard.** Time zone, storage, remote access, two-factor sign-in, a first app, or a restore from a backup.
- **Homeio Store.** The official catalogue, reviewed and refreshed every six hours. CasaOS stores remain a source you can add.
- **Custom apps** from Compose, a URL, `docker run` or a form, validated before they reach disk, with conflict checks.
- **Containers Homeio did not deploy:** name, icon, link, start, stop, restart and live logs. Right-click one to let Homeio manage it as an app (its data stays where it is, and it is put back as it was if it does not start), or to remove it.
- **Per-app restart policy** that Homeio acts on, off until set.
- **Automatic app updates**, off by default.
- **AI assistants over MCP.** Read-only keys see the server; keys that can act need your approval for each request.
- **Files:** live folders and Trash count, share links, a warning when the data disk is almost full.
- **Security:** password change, signed-in devices, recent sign-ins, password asked again before anything irreversible, notification on repeated failed sign-ins.
- **Restart Homeio** from Settings, and do not disturb for notifications.
- **Desktop:** server processes in Monitor, a live preview of minimized windows, apps pinned to the taskbar, Back up now from the launcher.
- **App settings:** a memory limit, and folders an app can only read.
- **Public apps behind a Homeio sign-in**, with a per-address rate limit, for apps published through the Cloudflare Tunnel.
- **USB drives:** import new photos, back up the drive, format it. **Google Drive:** quota, Shared with me, Recent, copy to this server.
- **Music keeps playing** after its window closes; **PDF** page thumbnails.
- **Wake on LAN:** Homeio wakes the computers you save, from Settings.
- **Alerts go further:** email by SMTP, webhooks (JSON, Discord, Slack, Home Assistant), and quiet hours.
- **Backups copied to a network share**, encrypted with your password.
- **Export and import settings** in one password-protected file.
- **A fixed address** that undoes itself if the server becomes unreachable, **your own domain with HTTPS** (Let's Encrypt or the Cloudflare Tunnel), SSH limited to the tailnet, and clearing Docker's build cache.
- **Link tiles on the desktop** (#76): right-click the desktop, *Add a link…*, and a name, an address and an optional icon make a tile next to the apps.
- **An app's network in its settings:** the Container card switches an app between its own network and the server's. On the server's network the port table gives way to the web page port.
- **Remote access first in each app's Network tab**, with the app's `name.homeio.me` address.
- **Save and restart** closes the app window, and the desktop icon shows the progress.
- **Recommended apps first** in the Homeio Store.

### Changed

- **App updates keep the installed database image.** A new major version of Postgres or Redis can refuse existing data, and a rollback cannot always read what the new one wrote.
- **Backups keep the system, not your files.** The nightly backup holds the database, app data, app definitions and settings; Documents, Downloads, Media, Pictures, USB drives, network shares and the Trash are left out, so seven copies no longer fill the disk. A restore no longer erases them either.
- **The lock screen is enforced by the server:** while the desktop is locked the API answers 423 and the terminal, consoles and app gateway refuse, until the password is entered.
- **Uninstalling an app and deleting its data asks for your password**, like a restore.
- **The Docker image runs as root**, like a script install, and app data goes to the mounted `/DATA`.
- **On Docker installs from 1.10**, compose files lost with the old image are rebuilt from the running containers at first start.

### Fixed

- **The terminal works in the Docker image.** Its native module only existed for glibc and never loaded on the Alpine image; it is now built for musl.
- **Sign-in loop** when a session expired.
- **Folder downloads** work again: `zip` is installed on the Docker image and on script installs, and a zip that cannot start answers an error instead of an empty file.
- **Restoring a backup with apps installed** no longer stops halfway after emptying `/DATA`.
- **Storage chosen at install** maps to the right disk, so app data stays inside `/DATA` and inside backups.
- **Ports are checked before an install or a network change:** a published port below 1024, one used by another app or one the server listens on (80, 443, 5432…) is refused with a clear message, and a failed redeploy puts the previous configuration back.
- **An app that exits at once is no longer reported as installed and running.**
- **Network readouts (#66, #69):** a wired server with an idle Wi-Fi radio no longer shows as offline.
- **Failed updates roll back:** a build or health check that fails now restores the previous version instead of leaving it half updated.
- Apps open on their `homeio.me` address when you browse through Remote access, instead of `host:port`.
- An app on the server's network can use a web page port below 1024, such as 80.
- Containers started outside Homeio open on their published port.
- Homeio's own dialogs replace the browser's confirm and prompt boxes.
- The system disk can no longer be formatted.
- Saving an app's settings no longer rejects a store icon served by Homeio.
- Notifications show the right icons, and Remote access is the first tile.
- Remote access trial dates show the year when it is not this year.

### Security

- **Dependency updates:** Next.js 16.4.6, `systeminformation` 5.33.19, `ws` 8.23.1, `node-forge` 1.4.4, `cross-spawn` 7.1.2.

### Known limits

- Apps installed from the old CasaOS catalogue and missing from the Homeio Store cannot update until the CasaOS source is added back.
- Immich installed from the old catalogue cannot update through the store: its services have different names.

---

## [1.12.0] - 2026-11-26

### Added

- **Mobile workspace and Home Screen install (#86, thanks @lucasromanomr).** On a phone, Homeio shows one tool at a time, with a toolbar on top and a Dock at the bottom. Open tools keep their state when you switch between them. Files, App Store, Monitor, Settings, Notifications, Terminal and app settings are adapted for touch. Homeio can be added to the Home Screen and then opens full screen, like an app.
- **Beta update channel (#85, thanks @lucasromanomr).** Settings → Updates → **Update channel**. Stable stays the default. Beta also offers the pre-releases published on GitHub. It applies to script installs; Docker keeps following its image tag. Homeio never offers a downgrade.
- **App Store source filter (#83, thanks @lucasromanomr).** Filter the catalog by source, together with search, categories and the Installed tab. Results are grouped by source, so a small catalog shows on the first page instead of after the official one.

### Fixed

- **Install failed with `ECONNREFUSED 127.0.0.1:5432` (#82).** On a machine where a PostgreSQL cluster already existed, the new cluster listens on 5433. The installer still wrote 5432 into `DATABASE_URL`, so the database migration failed. It now writes the cluster's real port.
- **App Store duplicates (#83).** A category declared by several catalogs shows once, and an app present in several catalogs always resolves to the same copy: the official catalog first, then the first configured source.
- **Bug report template.** It pointed to `/var/log/homeio`, which doesn't exist. It now gives the `journalctl` and `docker logs` commands.

### Security

- **Dependency updates (#81):** `systeminformation` 5.33.16 and `zod` 4.

### Changed

- **Contributors:** CI applies the database migrations before the tests and checks the schema (#84), and runs an integration test for the update channel (#85).

---

## [1.11.1] - Not published, shipped in 2.0.0

### Added

- **Weather without the browser's location (#70).** Settings → General has a **Weather location**: search a city, or take this browser's position once. It is saved on the server, so every device shows the same weather without asking for permission, also over Tailscale or a plain LAN address where browsers refuse geolocation. With no location set, each browser uses its own as before. The weather popover now says why there is no weather: no location yet, or the weather service could not be reached.
- **24-hour clock (#75, thanks @zahornyak).** Settings → General → **Time format** switches the status bar and lock screen clocks between 12-hour and 24-hour. The default follows the language, and the clocks change at once, without a reload.
- **Europe/Kyiv time zone (#74, thanks @zahornyak).**
- **Settings → About.** A new page at the bottom of Settings with the installed version and its release notes, the GitHub stars, the Discord, the number of active Homeio servers from homeio.app/stats, and links to sponsor the project. The stars and the server count are fetched by the browser only while the page is open.
- **Discord.** Homeio now has a community server: [discord.gg/KFzTbRbex3](https://discord.gg/KFzTbRbex3), for help, app configs and ideas.

### Fixed

- **Network readouts (#66, #69, thanks @ikhsanddy).** On a server wired to the network with an idle Wi-Fi radio, the status bar reported `wlan0` as offline with zero rates; it now reports the wired link. VPN tunnels such as `tailscale0` or `wg0` with an address now show as **Up** instead of **Unknown**, without a fake all-zero MAC.

### Security

- **Dependency updates:** `next` 16.4.3 (unauthenticated remote code execution in `use cache`, denial of service with Server Actions; the SVG image-optimizer issue did not apply, Homeio does not use the optimizer), `ip-address`, and in the development tools `vite` 8.3.3 (#72), `esbuild` 0.25 and `vitest` 4.1.12.

### Changed

- **Contributors:** the verify job now runs on pull requests (#68), and `PROJECT_AUDIT.md` is marked as a 1.6.1 snapshot (#67), thanks @ikhsanddy.

---

## [1.10.3] - 2026-10-14

### Fixed

- **Contributor tooling (thanks @cannnz).** The pre-commit hook ran the tests in watch mode and never returned in a terminal; it now runs them once (#62). `npm run test:coverage` timed out on the heavy desktop tests; tests now get 15 seconds (#64). Dead `AGENTS.md` links and stale versions, paths and testing notes in the docs are fixed (#61, #63).

### Security

- **Dependency updates (#60):** `compression` 1.8.2 (CVE-2026-87776), `next` 16.4.0, `sharp` 0.35.5 and others.

---

## [1.10.2] - 2026-10-12

### Added

- **Name, icon and link for containers Homeio did not deploy (#55).** App Settings in their right-click menu now opens a small panel to give them a display name, an icon URL and the URL **Open Dashboard** and **Copy URL** go to. Empty fields fall back to the Docker name and the default icon. The settings are kept by container name, so they survive the container being recreated.
- **The Terminal is a real shell (#58).** It now opens a full login shell on the server over the existing `/api/terminal` WebSocket, the same one an SSH login would give: on a direct install that is root, so `git`, `apt`, editors, `top` and anything else that runs in a terminal works, with colours, resizing, links and scrollback. Copy and paste are **Ctrl+Shift+C** / **Ctrl+Shift+V**, as in Ubuntu's terminal. **Open in Terminal** on an app drops into a shell inside its container. When the shell exits, Enter starts a new one. Where the shell cannot run (the Docker image, demo mode) the window falls back to the previous command terminal and its allow list.

### Fixed

- **The terminal WebSocket could never open a shell.** It loaded node-pty through a default import the package does not have, so every session failed with `Cannot read properties of undefined (reading 'spawn')`. On script installs, nginx also dropped the WebSocket upgrade on its way to Homeio; `/api/terminal` now has its own nginx location that passes it through. The new nginx configuration is written by `update.sh`, so an in-app update applies it on the update after this one; run `curl -fsSL https://raw.githubusercontent.com/doctor-io/homeio/main/scripts/update.sh | sudo bash` to apply it at once.

### Security

- **The terminal WebSocket only accepts Homeio's own pages.** Browsers send the session cookie on a WebSocket handshake from any page on the same site, including another app on the server's IP at a different port; the handshake is now refused unless its Origin matches the host it came in on.

---

## [1.10.0] - 2026-10-01

### Added

- **A reminder above the dock when a Homeio update is available.** It shows the new version and the one installed, with **Update now**, **Details** (opens Settings → Updates) and **Later**, which hides it for an hour for that version; a newer version shows straight away. It follows the existing *Update notifications* setting, and is not shown on the lock screen or in demo mode. In the Docker image, where Homeio cannot update itself, it shows `docker compose pull && docker compose up -d` instead of an Update now button; the update status now reports this as `canSelfUpdate`.
- **The desktop shows the real state of every app and container.** Stopped, crashed (with its exit code), restarting, unhealthy, degraded, paused and never started used to look the same, and containers Homeio did not deploy were grey whatever their state. They are now told apart, for Homeio apps and for other containers alike: running apps keep their colours, apps that are down turn grey, and a single glyph marks the states worth a look.
- **The Monitor keeps an hour and a day of history.** CPU, memory, temperature and network (download and upload) are sampled every 5 seconds in the background, even with the Monitor closed, so opening or refreshing it shows the last **15 min** (the default) or **1 h** at full resolution, or the last **24 h** as one-minute averages. Until Homeio has been up for the whole range, the charts spread the history they have across their full width instead of filling in from one side. Each chart shows current, average and peak values and the reading under the pointer. The history lives in the server's memory: it survives page refreshes, not a Homeio restart, and the chart says since when it has data. The temperature chart is left out on machines without a sensor.
- **A fuller Network tab in the Monitor.** Live download and upload, the default gateway and the DNS servers at the top; a throughput chart with the same 15 min, 1 h and 24 h views; and a card per active interface with its type, state, IPv4 and IPv6 addresses, MAC, link speed, DHCP or static address, live traffic, totals since boot and errors. Interfaces that are down or have no address are listed in one collapsed line each, and Docker and bridge interfaces are left out. In the Docker image the tab says it shows the container's network rather than the host's. The 1 h and 24 h charts now keep their real time scale and grey out the part with no data yet, so they look different from the 15 min view.
- **A monitoring Disks tab in the Monitor.** It no longer embeds the disk manager: partitioning, formatting and wiping stay in Settings, one click away through *Manage disks…*. The tab shows disk usage, a read and write throughput chart with the 15 min, 1 h and 24 h views, and a card per disk with its model, type and bus, live read and write speed, SMART health, temperature and power-on time when the disk reports them, and its partitions. Throughput comes from `/proc/diskstats`, so it also works in the Docker image, where partition mount points are left out because the container only sees its own.
- **App icons in the Monitor's container list.** A container that belongs to an installed app, as the app's own container or another service of its Compose stack, shows that app's icon instead of its initial.
- **Every open desktop switches to the restart or update screen.** Only the browser that clicked Reboot, Shut down, Factory reset, Restore or Update used to show it; every other browser and device lost the connection and sat on a dead desktop until someone reloaded it. The action is now announced on the system stream every desktop keeps open, and Homeio waits two seconds before stopping so the message goes out.
- **A reconnecting screen when Homeio stops answering.** A crash, a restart from the terminal, an update over SSH or a dropped network used to freeze the desktop with no explanation. A screen now fades in over the desktop, says how long Homeio has been away and keeps trying, with a **Try now** button. After 45 seconds it shows the restart command for your install (`systemctl` for the install script, `docker restart` in Docker). When Homeio answers again it says so and reloads if needed.

### Changed

- **Homeio is open source again, under the AGPL-3.0, from 1.10.0.** The Business Source License used for 1.9.6 and 1.9.7 was meant to stop companies from reselling Homeio, but it made Homeio source-available rather than open source, which kept it out of open source directories and worried contributors. The AGPL-3.0 is OSI-approved and still rules out a closed commercial fork: anyone who distributes a modified Homeio, or runs one as a service for others, must publish their changes under the same license. Use at home or at work is unrestricted. 1.9.5 and earlier stay MIT; 1.9.6 and 1.9.7 stay under the BSL.
- **Update checks follow published releases instead of the `main` branch.** An update used to be offered the moment a PR landed on `main`, minutes before its GitHub release and Docker image existed, so a Docker user pulling at that point got the old image. The check now reads the release GitHub marks as Latest, and **Update now** installs exactly that release's tag. `install.sh` and `update.sh` do the same: without `HOMEIO_REPO_BRANCH` they clone or fetch the latest release's tag with git, and fall back to `main` with a warning when GitHub cannot be reached. Servers that set `HOMEIO_REPO_BRANCH` keep following that branch.
- **The Cloudflare Tunnel connector is a Homeio component, not an app.** The `homeio-cloudflared` container is now labelled `io.homeio.component=cloudflare-tunnel` and no longer shows on the desktop as a container Homeio does not manage; connectors created by older versions are recognised by their exact name. A cloudflared you installed yourself stays a normal app, and Settings → Cloudflare Tunnel warns when it serves the same tunnel as Homeio's connector.
- **The Monitor's Processes tab shows load and temperature at the top.** Net RX and Net TX were container totals since start, not live load; they stay in the Network tab. Their place goes to the 1-minute load average, with the 5 and 15-minute values under it, and the CPU card shows the current temperature in small type. The temperature chart sits next to the network chart and says so when the machine has no sensor. The separate Load Average card is gone, and Disk Usage moved to the Disks tab.
- **The Monitor's history charts are drawn as smooth curves.** Busy charts used to turn into sharp zigzags between 5-second samples. The curve never rises above a peak or dips below zero between two samples.
- **Homeio does much less work when nobody is looking.** System metrics are read from `/proc` and `/sys` instead of spawning about 130 commands per snapshot, which with the new history sampler would have been some 900 commands a minute on an idle server. Temperature, Wi-Fi link, the disk list, preferences, security settings and `docker compose version` are cached for a few seconds to a few minutes and dropped as soon as Homeio changes them.
- **Homeio stays responsive with many desktops open.** Load tests with up to 400 simultaneous users found several bottlenecks, now gone: App Store requests share one catalog check instead of each running their own and rewriting the store registry, API routes look the session up once instead of twice, signed-out visitors share one "do accounts exist" lookup, and Homeio listens with a deeper accept queue. On script installs nginx keeps more idle connections to Homeio, closes them before Node does (which caused random 502 errors), and allows 4096 connections per worker instead of 768.
- **The log file is rotated at 10 MB, and the Logs window opens instantly.** The file grew forever (81 MB after two months on the demo) and each Logs open read all of it to show the last 500 lines. Homeio now keeps the current file and one previous one, writes lines in batches, and reads the Logs window from the end of the file.

### Security

- **Security headers on every response, and nginx no longer shows its version.** The dashboard controls the whole machine, but nothing stopped another site from embedding it in a hidden frame to trick a signed-in admin into clicking. Homeio now sends `X-Frame-Options: DENY`, a `frame-ancestors 'none'` Content Security Policy, `X-Content-Type-Options: nosniff`, a Referrer-Policy, a Permissions-Policy that denies the camera and microphone and keeps location for Homeio's own pages, and HSTS. Because the app sends them, they apply behind the Cloudflare tunnel, behind nginx and in the Docker image. `install.sh` and `update.sh` also turn off `server_tokens` in nginx.
- **Uploads are checked by Homeio before nginx streams them.** On script installs nginx sent uploads straight to the upload server, which only checked the cookie's signature: a signed-out cookie kept working until it expired, and demo visitors could upload while every other change was refused. nginx now asks Homeio first, which checks the session in the database and applies demo mode. The upload server keeps its own check as a second layer. Docker installs were not affected.

### Fixed

- **fail2ban would not start on Debian 12 and later.** These releases no longer ship rsyslog, so `/var/log/auth.log` does not exist and fail2ban gave up on the SSH jail. `install.sh` and `update.sh` now set fail2ban to read the systemd journal and install `python3-systemd`, which it needs for that.
- **The Monitor's Disks tab was always empty in the Docker image, and said nothing about why.** Disks are listed with `lsblk`, which the image did not include, and any failure was turned into an empty list. The image now ships `lsblk`, so Docker installs list the host's disks, read-only: formatting, partitioning, mounting and wiping are disabled there with a note that they need the script install. When disks cannot be listed at all, the tab now gives the reason (not Linux, `lsblk` missing). Empty network block devices and zram swap are no longer listed as disks.
- **The in-app update installed `main` even on a server following another branch.** The check compared against `HOMEIO_REPO_BRANCH`, but `update.sh` ran without it and fell back to `main`, so the version offered and the version installed could differ.
- **Uploads failed with a 502 after a reboot or a restart of the D-Bus helper.** The upload server and the D-Bus helper shared `/run/home-server`, so restarting either one deleted the other's socket. The upload server now has its own runtime directory, `/run/home-server-upload`.
- **The update check could fail for everyone on a busy server.** Every desktop and Settings load asked GitHub for the latest release, and GitHub allows 60 unauthenticated calls an hour, so a busy server (the public demo, within minutes) got an error until the hour reset. The latest version is now remembered for an hour, a failed check is retried after five minutes, and the last known version is shown in the meantime. **Check now** still asks GitHub directly.

### Removed

- **The tarball install path.** `install.sh` and `update.sh` only install with git now. `HOMEIO_RELEASE_TAG` and `HOMEIO_RELEASE_TARBALL_URL` stop the script with a message instead of being ignored; pin a version with `HOMEIO_REPO_BRANCH=v1.10.0`, which fetches that tag with git. The tarball path in `update.sh` ran `rsync --delete` without excluding `.env` or `bin/`, so it would have deleted the server's configuration.

---

## [1.9.7] - 2026-09-26

### Changed

- **The usage stats ping says how Homeio is installed and on which distribution.** Every server reported `linux` as its OS, which told nobody anything. The ping now adds `install` (`docker` or `host`) and, for host installs, the `ID` and `VERSION_ID` from `/etc/os-release`, such as `debian` `12` or `ubuntu` `24.04`. Docker installs send no distribution: inside a container that file describes the image, not the machine. The kernel version is deliberately left out; it is close to unique per machine and says little. [homeio.app/stats](https://homeio.app/stats) shows both breakdowns.

---

## [1.9.6] - 2026-09-26

### Security

- **Dependencies with known vulnerabilities are updated.** Next.js 16.3.6 fixes server-side request forgery, a proxy bypass and several denial-of-service bugs; systeminformation fixes a command injection in `networkInterfaces()`, which Homeio calls for system stats; drizzle-orm, js-yaml, ws, sharp and a set of transitive packages are patched too. `npm audit --omit=dev` now reports nothing. The optional `usocket` add-on used by the D-Bus helper pulled in node-gyp 7 and the long-deprecated `request`; it is now built with node-gyp 11. The mobile app moves to Vite 8.
- **Partitions can only be mounted inside `/mnt`, `/media`, `/srv` or `/DATA`.** A mount point was accepted anywhere outside a short blocklist, so a partition could be mounted over `/etc/ssh` or `/root` and hide what was there. The folders themselves are refused too, so a mount can't cover `/DATA`.
- **Two slow regular expressions in the Cloudflare Tunnel settings are gone.** A domain or subdomain made of a long run of `/` or `-` took quadratic time to normalize.

### Changed

- **Homeio is now source-available under the Business Source License 1.1, replacing MIT.** Running it for yourself, your household or your organization stays free, including in production and with modifications. What needs a commercial license is offering it to others as a hosted or managed service, or selling it, including preinstalled on hardware. Each version converts to the Apache License 2.0 four years after release. Versions up to and including 1.9.5 remain MIT.

---

## [1.9.5] - 2026-09-26

### Added

- **Anonymous usage stats, with public totals.** A minute after startup and then every 12 hours, a production server sends a random instance ID, the Homeio version, the CPU architecture and the OS to `https://homeio.app/api/stats`. Nothing else is sent, and the IP address is not stored. The counts are public at [homeio.app/stats](https://homeio.app/stats), so what is collected and what it shows are both visible. Turn it off in Settings → Advanced → Usage Stats, or with `HOMEIO_TELEMETRY=false`, which also locks the setting off.

### Fixed

- **The README described telemetry that no longer existed.** The PostHog startup ping was removed in 1.5.10, but the README and `.env.example` kept documenting it while the roadmap said there was none. All three now describe the stats ping above.

---

## [1.9.3] - 2026-09-16

Also from [#37](https://github.com/doctor-io/homeio/issues/37), found because the reporter had created a second account on his own single-user server without meaning to.

### Security

- **A script-installed server reachable from the internet would create an account for anyone who asked.** Registration was gated on `usersExist && !AUTH_ALLOW_REGISTRATION` — an environment variable duplicating a fact the database already held — and `install.sh` wrote that variable as `true` and never turned it off. `.env.example` said `false`, which is why it went unnoticed; Docker installs defaulted closed and were never affected. There are no roles in Homeio, so a second account carries the same access as the first: terminal, files, Docker, disk operations, factory reset. The register *page* redirects away once an account exists, so the UI hid this; the API enforced nothing.

  The variable is removed rather than corrected. The database decides: one account, and registration closes behind it.

  **If you installed with `install.sh` and published your server**, check Settings → Users for accounts you did not create. Existing accounts keep working after this update — it only prevents new ones.

---

## [1.9.2] - 2026-09-16

Issue [#37](https://github.com/doctor-io/homeio/issues/37): locked out on the
registration page, on a server that already had an account.

### Fixed

#### Authentication behind a proxy or CDN

- **A cache in front could lock everyone out of their own server.** The proxy set
  no `Cache-Control` on its own responses, so a tunnel or CDN configured to cache
  aggressively was free to keep them — including the `307 -> /register` an install
  answers while it is still empty. Once that redirect was cached, every later
  visitor was sent to registration however many accounts existed, and an
  authenticated one had their session cookie cleared on the way back. Incognito,
  another browser and another device all failed identically, because the cache sat
  upstream of all three. Every non-static response now says `private, no-store`;
  immutable assets never reach that middleware and keep their long-lived caching.
  The documentation recommends putting Homeio behind exactly such a tunnel.
- A failed "are there any accounts" lookup was read as "fresh install". A momentary
  database or network hiccup therefore signed everyone out and offered the machine
  up for registration. Not knowing now answers "accounts exist": a genuinely fresh
  install pays one redirect to `/login`, where the old answer cost a running
  install its sessions.

#### Container logs

- Containers that colour their output — most Node images, Uptime Kuma among them —
  had their escape sequences printed as literal `[36m` and `[38;5;119m` noise, most
  of the width of the pane. Worse, `\x1b[33mWARN:` leaves no word boundary before
  WARN, so level detection missed it and the line fell through to the stderr badge:
  every warning was labelled a red error. Escapes are stripped where the line is
  parsed, so the level is read from clean text.

---

## [1.9.1] - 2026-09-14

Issues [#31](https://github.com/doctor-io/homeio/issues/31), [#32](https://github.com/doctor-io/homeio/issues/32), [#33](https://github.com/doctor-io/homeio/issues/33) and [#35](https://github.com/doctor-io/homeio/issues/35), reported while migrating from CasaOS, plus the faults those reports turned up around them.

### Added

#### Cloudflare Tunnel

- Publish an installed app on a public hostname from Settings → Integrations, without editing the tunnel's ingress by hand. Homeio creates the DNS record and the ingress rule through the Cloudflare API and keeps the catch-all rule last.
- The connector token can be pasted as the whole `cloudflared service install eyJ…` command Cloudflare hands you — the token is extracted from it.
- Tokens are validated before they are stored, so a token that cannot work is refused at the point of entry instead of failing silently later.
- A saved token is masked and its field locked; editing is deliberate rather than accidental.

#### Apps

- An app's link can be set explicitly, for cases where the address Homeio would guess is not the one that reaches it — a tunnel hostname, a reverse proxy, a non-standard port ([#33](https://github.com/doctor-io/homeio/issues/33)).
- Containers running on the host that Homeio did not deploy are listed on the desktop in a muted state, so the machine's real contents are visible in one place ([#31](https://github.com/doctor-io/homeio/issues/31)).
- Custom app definitions imported from a compose file can be removed again.

### Fixed

#### Backup and restore

- **Restoring a backup could empty the database and delete every backup on the machine**, then present the registration screen as though the install were new. The reset dropped only the `public` schema while the migration journal lives in `drizzle`, so the dump's own `CREATE SCHEMA drizzle` failed 25 lines in — with the wipe already committed. The reset and the reload now run as one transaction, the archive is checked for a database dump before anything is deleted, and the stored backups are excluded from the wipe.
- A restore left the app stores the user had added behind: the registry lives beside the compose stacks rather than under the data root, and was never part of the archive. It is archived and restored now, and an older archive that does not carry one leaves the sources on disk alone.
- A successful restore ended with no container running. `docker compose down` removes the containers, so nothing was left for a restart policy to revive, and the desktop's Start button could not recover it. The stacks are recreated before the reboot.

#### App store

- Adding or removing a store source could silently drop the others. Concurrent read-modify-write cycles on the registry overwrote each other, and a corrupt registry fell back to the official catalog without saying so ([#32](https://github.com/doctor-io/homeio/issues/32)).

#### Integrations

- A tunnel pointed at `localhost` returned 502 on any tunnel with more than one connector. The origin is now the LAN address, overridable with `HOMEIO_TUNNEL_ORIGIN_HOST`.
- Tailscale asked again for details it already had; a connected node now says so instead of showing an empty form.

#### Notifications

- The list is ordered newest-first, and the ordering is applied to the merged list rather than to each half — persisted app events no longer sit above a status snapshot from seconds ago ([#35](https://github.com/doctor-io/homeio/issues/35)).

#### Appearance

- Changing the wallpaper re-downloaded the image twice on every switch; wallpapers are now cached for a year, which over a tunnel is the difference between a click doing nothing and a click working.
- Reloading the page flashed the default wallpaper before the saved one appeared, and the crossfade was too fast to read as a transition.

#### Docker image

- **`docker compose up -d` did not start.** The compose file shipped `change-me-to-a-random-32-char-secret` as the session secret, which production explicitly refuses, so the quickstart in the README crash-looped on the instrumentation hook and answered 500 on `/api/health`. The entrypoint now generates a secret when none is supplied — as the Linux installer has always done — and keeps it in the stacks volume so sessions survive a restart.
- The container had no `docker` CLI and could not reach the socket, so app management degraded silently. The CLI and compose plugin ship in the image, and the entrypoint detects the socket's group.

#### Scripts

- `uninstall.sh` re-enabled nginx's default vhost unconditionally, even on a run that removed nothing. Because that vhost listens with `default_server` and Homeio's does not, the server answered every request by IP with "Welcome to nginx!" while the app kept running — a live server taken off the air by a script that was supposed to have done nothing.
- `uninstall.sh` crashed with `reply: unbound variable` when run non-interactively over SSH.

### Security

- Archive extraction rejects entries that escape their destination, disk wipes validate their target, and sign-in rate limiting now counts per account as well as per address, so a spread of source addresses still trips the lockout.

## [1.7.24] - 2026-07-02

### Added

#### Mobile App (preview)

- `apps/mobile` — a [Capacitor](https://capacitorjs.com/) shell for Android and iOS that connects to a Homeio server over Tailscale (moved to [doctor-io/homeio-mobile](https://github.com/doctor-io/homeio-mobile) after this release)
- The bundled Connect screen probes `GET <address>/api/health`, then navigates the WebView onto the server's own origin — login, terminal WebSocket, SSE, and uploads all run first-party, so nothing is re-implemented and no CORS or auth bridging is involved
- Requires the official Tailscale app on the phone; Homeio does not embed the tunnel and never stores your password
- Native platform folders are generated locally and git-ignored — see the app's own repository

#### Documentation

- Demo GIF in the README showing the desktop shell, command palette, file manager, and terminal
- Live demo link ([demo.homeio.app](https://demo.homeio.app))

### Changed

- `apps/` is excluded from ESLint and TypeScript compilation — the mobile app builds independently of the server workspace

---

## [1.7.23] - 2026-06-02

### Added

#### Two-Factor Authentication (TOTP)

- Enrol any authenticator app (Google Authenticator, Authy, 1Password, Bitwarden) from **Settings → Users & Access** — QR code plus manual key, confirmed with a 6-digit code
- Ten single-use backup codes revealed once at enrolment, with copy/download and an acknowledgement step
- Login becomes two steps once 2FA is on: a correct password issues a short-lived (5 min) stateless partial-auth token instead of a session, and the TOTP code exchanges it for the real session cookie
- "Use backup code instead" toggle on the login TOTP step
- Disable 2FA with a current TOTP code or a backup code; disabling revokes every session for the user, so a captured cookie cannot ride the change
- RFC 4226 / 6238 implementation on Node's `crypto` — 160-bit base32 secrets, constant-time comparison, configurable drift window, verified against the RFC reference vectors
- Secrets encrypted at rest with AES-256-GCM; the key comes from `AUTH_TOTP_ENCRYPTION_KEY` or is derived from `AUTH_SESSION_SECRET` via HKDF-SHA256
- New endpoints: `POST /api/v1/auth/2fa/setup`, `/2fa/verify`, `/2fa/disable`, and `/api/v1/auth/login/totp`; `GET /api/auth/me` now returns `twoFactor { enabled, enrolledAt }`

### Security

- **Unauthenticated SSE streams** — `/system`, `/docker/stats`, and `/store/operations` built their `ReadableStream` without a session check, so anyone with network access could read live metrics. All three now return 401 before any work happens. `docker/stats/stream` also incremented its connection counter before authenticating, a small DoS vector.
- **2FA hardening** — enrolment and backup-code writes are conditional (compare-and-set) updates, so concurrent requests cannot overwrite an enrolment or spend one backup code twice; partial-auth tokens are rate-limited (429 after 5 wrong codes) and single-use; every wrong-code path collapses to one error shape so responses never reveal which state changed.
- **Username enumeration** — a failed login now runs `verifyPassword` against a fixed dummy hash on the user-not-found path, so response timing no longer leaks whether a username exists.
- **Architecture test guard** — a new spec scans every `app/api/v1/**/route.ts` and fails when an exported handler neither calls `authenticateSession` nor appears in an explicit allowlist. The allowlist snapshots the 65 routes that are currently unauthenticated and can only shrink.

### Fixed

#### Stability & Raspberry Pi hardening

- **Hung compose operations** — `docker compose` subprocesses had no wall-clock bound, so a hung daemon or a dropped Wi-Fi connection mid-pull held the app's operation guard until restart, blocking every later install. Now capped by `DOCKER_COMPOSE_TIMEOUT_MS` (default 5 min, minimum 30 s), with `maxBuffer` limited to 10 MB to protect Pi RAM.
- **Unbounded memory growth** — `latestOperationEvent` gained an entry on every operation step and never dropped them. Terminal entries are now purged after a 60 s grace window (1 s under tests); late clients fall back to the database snapshot.
- **OOM kills on Pi 3** — the entrypoint defaults `NODE_OPTIONS=--max-old-space-size=768` when the operator has not set it, and `docker-compose.yml` gains `mem_limit: 1g` so the OOM killer targets Homeio deterministically instead of a random sibling container.
- **File search blocking the event loop** — `searchFiles` walked the tree with no bound and no yields, stalling SSE heartbeats on large mounted shares. Now bounded by `FILES_SEARCH_TIMEOUT_MS` (default 10 s, per-request override available), yielding between sub-walks and returning a `truncated` flag.
- **Slow graceful shutdown** — the progress `setInterval` in `pullImagesWithProgress` is `unref()`'d, so SIGTERM during an image pull no longer waits out the 8 s shutdown window and risk escalation to SIGKILL.
- **Install script failure** — the nginx config heredoc was unquoted, so bash under `set -u` tried to expand `$host` and aborted mid-install ([#26](https://github.com/doctor-io/homeio/issues/26)).
- **Catalog bootstrap taking down registration** — a single CasaOS stack with duplicate YAML keys threw during the catalog parse, which 500'd `/api/auth/register`. Broken entries are now skipped with a warning, and registration no longer depends on the bootstrap succeeding.
- **Missing `busboy` dependency** — imported at runtime by the file and Google Drive upload routes but absent from `package.json`; a fresh `npm install` would have failed the production build.
- **`DEMO_MODE` ignored** — `/login` was statically prerendered, baking in `isDemoMode=false`, so flipping the flag and restarting changed nothing. The page is now rendered dynamically.
- **TOTP login blocked by the proxy** — `/api/v1/auth/login/totp` returned a generic 401 before the handler ran, since the caller has no session cookie at that point. Added to the public-route allowlist; the route validates its own partial-auth token.

### Changed

- **Multi-arch Docker image** — `ghcr.io/doctor-io/homeio` now publishes `linux/amd64` and `linux/arm64` manifests. Pi 4/5 users no longer receive an emulated x86 image or a "no matching manifest" error.
- `lint-staged` glob contained a stray space (`*.{js, jsx,ts,tsx}`) that silently skipped ESLint on staged `.jsx` files

---

## [1.6.28] - 2026-05-23

### Fixed

#### In-app updater

- **Bug**: in-app updates from 1.6.22+ left the server stuck on "Applying Homeio update…" because `go build` aborted with `GOCACHE is not defined and neither $XDG_CACHE_HOME nor $HOME are defined`. The updater is scheduled via `systemd-run --no-block`, which starts a transient unit with a minimal environment — `$HOME` and `/usr/local/go/bin` were missing. `build_upload_server` exited hard before `start_service` ran, so the recovery screen polled `/api/health` forever.
- Fix: pass `HOME=/root` and an explicit `PATH` (including `/usr/local/go/bin`) to the `systemd-run` invocation in `scheduleSystemUpdate`, and defensively export `HOME`/`GOCACHE`/`GOPATH` inside `build_upload_server` so the script is safe regardless of how it is invoked.

> **Manual recovery for servers already stuck** (the fix can only protect *future* updates):
>
> ```bash
> sudo systemctl start home-server
> sudo bash -c 'export HOME=/root && cd /opt/home-server/services/upload-server && \
>   /usr/local/go/bin/go build -o /opt/home-server/bin/upload-server . && \
>   systemctl restart home-server-upload'
> ```

---

## [1.6.0] - 2026-05-04

### Added

#### Tailscale Integration

- Settings panel for configuring Tailnet and auth key (encrypted at rest)
- Status indicator in the status bar with live popover (hostname, IP, TUN device, connection state)
- Install & activate flow: downloads the official Tailscale Linux client via `install.sh`, enables `tailscaled` via systemd, and runs `tailscale up` — all from the UI
- Local status polling (`tailscale status --json`) with structured error states: `missing_tun`, `service_unavailable`
- Proxmox LXC guidance banner when `/dev/net/tun` is not available

#### Google Drive Integration

- Full OAuth 2.0 flow with encrypted token storage (access + refresh tokens)
- File browser with folder navigation, download, and upload support
- Multiple account connections support
- Redirect URI auto-derived from `window.location.origin` — no manual configuration needed for LAN/Tailscale access

#### Go Upload Sidecar

- Streaming multipart upload server in Go (`services/upload-server/`) routed via nginx Unix socket
- Eliminates Node.js memory pressure for large file uploads (tested up to 10 GB)
- Validates session HMAC locally without a DB round-trip

#### Server Info & Disk Management

- Server information panel: CPU model, RAM, OS, uptime, network interfaces, thermal sensors
- Disk manager: list drives, partitions, usage, mount points
- Disk and temperature warnings in the desktop shell notification area

#### UI — Kora Icon Set

- Replaced all placeholder icons with the Kora SVG icon set
- Added scalable weather, status, and system icons

### Fixed

#### Tailscale (security & correctness — audit follow-up)

- **Bug**: stored auth key was never used for activation; clicking "Activate" with a saved key required retyping it — the install route now reads from the database when no key is provided in the request body
- **Security**: auth key was passed as `--auth-key=<raw>` CLI argument, exposing it in the process list — now written to a mode-0600 temp file and passed as `--auth-key=file:<path>`, cleaned up in `finally`
- **Robustness**: added in-process concurrency lock to prevent overlapping `installTailscale` calls
- **UI**: `status-yellow` CSS token (undefined in theme) replaced with `status-amber`
- **UX**: "Activate" button now enabled when credentials are already saved, even if the auth key field is empty
- **Error display**: install script failures now surface the real `stderr` from `apt-get` instead of a truncated `error.message`

#### Google Drive

- Redirect URI field now shows the correct server URL (`window.location.origin`) instead of always defaulting to `http://localhost:3000`

#### General

- Password fields (`Client secret`, `Auth key`) wrapped in `<form>` elements — eliminates browser accessibility warning and enables Enter-to-submit
- API access hardened; upload route protected
- Upload server Unix socket permissions corrected

### Tests

- 16 new tests covering Tailscale routes and service:
  - `GET /api/v1/system/tailscale/status`: connected, not-installed, error
  - `POST /api/v1/system/tailscale/install`: body key, stored key fallback, no key, TUN error, concurrency guard
  - `getLocalTailscaleStatus`: CLI absent, Running state, missing TUN, service unavailable
  - `installTailscale`: file-based key, temp file cleanup on failure, concurrency rejection

### Infrastructure

- `scripts/install.sh`: hostname configuration, Node 22, Go 1.23, Docker, yq, nginx reverse proxy, systemd units for main app + upload sidecar + D-Bus helper
- `scripts/update.sh`: zero-downtime update flow with service restart
