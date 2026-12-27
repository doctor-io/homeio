<h1 align="center">
  <a href="https://demo.homeio.app"><img src=".github/dockerhub/banner.webp" alt="Homeio: your home server, as a desktop in your browser" width="100%" /></a>
</h1>

<p align="center">
  <strong>Turn a Linux PC, mini PC or Raspberry Pi into your own private cloud.</strong><br />
  Install Docker apps, manage files, back up your data and monitor your server from a familiar desktop in your browser. An open-source alternative to CasaOS, Umbrel and Portainer.
</p>

<p align="center">
  <a href="https://github.com/doctor-io/homeio/releases"><img src="https://img.shields.io/github/v/release/doctor-io/homeio?style=flat-square&color=f97316" alt="Latest release" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue?style=flat-square" alt="License: AGPL-3.0" /></a>
  <a href="https://github.com/doctor-io/homeio/pkgs/container/homeio"><img src="https://img.shields.io/badge/docker-ghcr.io-2496ed?style=flat-square&logo=docker&logoColor=white" alt="Docker image" /></a>
  <a href="https://discord.gg/KFzTbRbex3"><img src="https://img.shields.io/badge/discord-join-5865f2?style=flat-square&logo=discord&logoColor=white" alt="Discord" /></a>
</p>

<p align="center">
  <a href="https://demo.homeio.app"><strong>Live demo</strong></a>
  &nbsp;·&nbsp;
  <a href="https://homeio.app">Website</a>
  &nbsp;·&nbsp;
  <a href="#quick-start"><strong>Quick start</strong></a>
  &nbsp;·&nbsp;
  <a href="https://homeio.app/stats">Usage stats</a>
  &nbsp;·&nbsp;
  <a href="./CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src=".github/dockerhub/facts.webp" alt="70+ apps in the Store, free on your own hardware, open source under AGPL-3.0, for AMD64 and ARM64" width="100%" />
</p>

<p align="center">
  Try the demo with <code>homeio</code> / <code>homeio26</code>
</p>

**Free and open source (AGPL-3.0).** Run Homeio on your own hardware, on your local network, without a cloud account or subscription. The optional managed remote access service at `name.homeio.me` is separate. If Homeio looks useful, [star the repo](https://github.com/doctor-io/homeio) to follow its development.

---

## Quick start

Choose how you want to run Homeio. Both options include the web desktop and Docker app management.

### Linux (native install)

For Debian, Ubuntu and Raspberry Pi OS on x86-64 or ARM64. Choose this for the broadest access to host features, including Samba shares, USB storage and system management.

```bash
curl -fsSL https://get.homeio.app | sudo bash
```

Open `http://your-server-ip` and create your local administrator account. You can [inspect the installer](./scripts/install.sh) before running it.

### Docker Compose

Already running Docker? Try Homeio as a container, with PostgreSQL included.

```bash
git clone https://github.com/doctor-io/homeio.git
cd homeio
docker compose up -d
```

Open `http://your-server-ip:12026` and create your local administrator account.

See the [full installation guide](https://homeio.app/install) for requirements, updates, configuration and security notes.

**Real-world VM smoke tests (v2.1.3):** Debian 12 and Ubuntu 24.04 ARM64 (native), and DietPi 10.10.2 ARM64 (Docker). Registration, app deployment and reboot recovery passed, with a known native cloud-image boot-delay caveat. See the [compatibility report](./doc/qa/compatibility-2.1.3.md) for the exact results and untested configurations.

## See it

**Your server gets a desktop.** Windows, a dock, widgets, and one search for your apps, settings and actions.

<p align="center">
  <img src=".github/dockerhub/launcher.webp" alt="The Homeio launcher with built-in and installed apps" width="100%" />
</p>

**70+ apps, installed in a click.** Jellyfin, Immich, Home Assistant, Nextcloud, Vaultwarden, Pi-hole and many more, from a Store where every app is reviewed.

<p align="center">
  <img src=".github/dockerhub/apps.webp" alt="Icons of apps in the Homeio Store" width="100%" />
</p>

<p align="center">
  <img src=".github/dockerhub/store.webp" alt="The Media category of the Homeio Store" width="100%" />
</p>

**Your photos stay at home.** Places, faces and search by content, worked out on your own server.

<p align="center">
  <img src=".github/dockerhub/photos.webp" alt="Homeio Photos, sorted by day" width="100%" />
</p>

<p align="center">
  <img src=".github/dockerhub/map.webp" alt="Photos on a map, drawn by your own server" width="100%" />
</p>

**Files, without the terminal.** Upload, move, share a link, preview or edit in the browser.

<p align="center">
  <img src=".github/dockerhub/files.webp" alt="The Files app showing the Pictures folder" width="100%" />
</p>

**Know that everything is fine.** Processor, memory, network and disks, for the server and for each app.

<p align="center">
  <img src=".github/dockerhub/monitor.webp" alt="Monitor: Everything's fine, 10 apps running" width="100%" />
</p>

**Backups that run while you sleep.** Apps, their data and settings every night, with an optional encrypted copy on another machine.

<p align="center">
  <img src=".github/dockerhub/backup.webp" alt="Backup and restore, with the last 14 nights" width="100%" />
</p>

**Light or dark.**

<p align="center">
  <img src=".github/dockerhub/dark-store.webp" alt="Homeio Store in dark mode" width="49%" />
  <img src=".github/dockerhub/dark-photos.webp" alt="Homeio Photos in dark mode" width="49%" />
</p>

## Independent reviews and projects

- [Homeio: A Friendly Starting Point for Your First Home Server](https://www.digikey.com/en/maker/blogs/2026/homeio-a-friendly-starting-point-for-your-first-home-server) — Nate Larson, DigiKey Maker (October 2026). A hands-on installation and overview of an earlier Homeio release.
- [Build a local NVR with Frigate, Homeio and LattePanda Mu Ultra](https://www.digikey.com/en/maker/projects/build-an-ai-powered-nvr-with-the-lattepanda-mu-ultra-and-frigate/31288093d7d1496bb9c34fc059f8cab0) — a real-world self-hosted camera recording project from DigiKey Maker.

These articles cover earlier Homeio releases. For current setup instructions, see the [installation guide](https://homeio.app/install) and [release notes](./CHANGELOG.md).

## Features

**Desktop**
- Desktop shell with taskbar, launcher, snapping windows, command palette (`⌘K`), widgets and lock screen, in light and dark
- First-run wizard: time zone, storage, remote access, two-factor sign-in, a first app, or a restore from a backup
- Real-time system metrics (CPU, memory, disk, network) over SSE
- Notifications for app events, container crashes, disk warnings and task failures, with do not disturb
- Weather widget with location-based conditions
- Link tiles that open any address, next to your apps

**Apps and Docker**
- Homeio Store: install, update and uninstall Docker Compose apps from a reviewed catalogue; CasaOS store archives and your own sources can be added
- Custom apps from Compose, a URL, `docker run` or a form
- Live stats, logs, start, stop and restart for every container, including the ones Homeio did not deploy
- Per-app restart policy, memory limit, read-only folders, and the choice between the app's own network and the server's
- Optional automatic app updates that keep your database version
- AI assistants over MCP: read-only keys, or keys that act after you allow each request
- Container log viewer with real-time streaming, log-level badges, keyword filter and download
- Cloudflare Tunnel: publish an app on a public hostname from the UI; Homeio creates the DNS record and the ingress rule for you

**Photos and machines**
- Photos: your Pictures folder with albums, a map with place names, faces and search by content, all on your server and offline
- Machines: virtual machines, Home Assistant OS in a few clicks, USB sticks passed through, each with its own address on your network

**Files and storage**
- File manager: live folders, share links, upload with progress, download, multi-select copy/move, conflict resolution, audio/video/image/PDF preview and a Monaco code editor
- USB drives: auto-detect, mount, browse, eject, import new photos, back up or format
- Google Drive: browse, quota, Shared with me, and copy to this server
- Local folder sharing over Samba, and SMB network mounts
- Backup and restore: scheduled archives of the database, app data, app definitions and settings, with an optional encrypted copy on a network share. Personal files (Documents, Downloads, Media, Pictures), USB drives, network shares and Trash need separate backups

**Remote access**
- Your server at `name.homeio.me` from anywhere, with HTTPS and nothing to set up on your router; each app gets its own address
- Set up from the first-run wizard or Settings → Network; free for 30 days, then a subscription managed at [homeio.me/account](https://homeio.me/account)
- Prefer your own setup? Tailscale and Cloudflare Tunnel are on the same page, and your own domain gets HTTPS through Let's Encrypt

**System**
- Terminal: a real login shell on a script install, a one-command terminal on the Docker image, or a shell inside any app's container
- Scheduled tasks: built-in cron for shell commands, app restarts, backups and image pulls, no SSH needed
- Monitor: CPU, memory, disks with SMART health, temperatures and processes, with history
- Network manager for WiFi and Ethernet via NetworkManager, and a fixed address that undoes itself if the server becomes unreachable
- Alerts by email, webhooks (Discord, Slack, Home Assistant) and quiet hours; Wake on LAN for your other computers
- Security: two-factor sign-in, signed-in devices, recent sign-ins, and settings export to one password-protected file

**Phone**
- The Homeio app for Android, on each [GitHub release](https://github.com/doctor-io/homeio/releases) as `homeio.apk`: reach your server at home or through Remote access

---

## Install

### Docker Compose

Requires Docker and Docker Compose.

```bash
git clone https://github.com/doctor-io/homeio.git
cd homeio
docker compose up -d
```

Open `http://localhost:12026`. The database is included, so there is nothing else to set up. On first run the app routes to `/register`; once you create your account, registration closes.

> [!IMPORTANT]
> Change `AUTH_SESSION_SECRET` in `docker-compose.yml` before exposing Homeio outside your LAN.

**Update:**

```bash
docker compose pull && docker compose up -d
```

### Linux install script

For bare-metal or VM installs on Debian, Ubuntu and Raspberry Pi OS:

```bash
curl -fsSL https://raw.githubusercontent.com/doctor-io/homeio/main/scripts/install.sh | sudo bash
```

The app listens on `127.0.0.1:12026` and is exposed on `:80` through Nginx.

**Update:**

```bash
curl -fsSL https://raw.githubusercontent.com/doctor-io/homeio/main/scripts/update.sh | sudo bash
```

<details>
<summary><strong>Uninstall</strong></summary>

Keeps your data:

```bash
curl -fsSL https://raw.githubusercontent.com/doctor-io/homeio/main/scripts/uninstall.sh | sudo bash
```

Full purge, removes everything:

```bash
curl -fsSL https://raw.githubusercontent.com/doctor-io/homeio/main/scripts/uninstall.sh | sudo bash -s -- --purge --yes
```

</details>

---

## Security notes

- Set `AUTH_SESSION_SECRET` to a random string of 32+ characters before exposing Homeio outside your LAN
- For HTTPS from outside, use Remote access (`name.homeio.me`), your own domain with Let's Encrypt from Settings → Network, the Cloudflare Tunnel, or your own TLS reverse proxy; the `Secure` cookie flag is set automatically when requests arrive over HTTPS
- The built-in terminal is a full shell on the host (or inside a container) for whoever is logged in; only the one-off command API is limited to an allowlist
- Found a vulnerability? Report it privately, see [SECURITY.md](./SECURITY.md)

## Limitations

- **Single user**: one account per installation; registration closes after first setup
- **Linux only**: the install script targets Debian, Ubuntu and Raspberry Pi OS; Docker works on any platform
- **Network manager**: WiFi and Ethernet management needs NetworkManager with D-Bus
- **USB drives**: need `udisks2` and `udev` on the host; not available inside Docker without extra configuration
- **Machines**: need hardware virtualization (`/dev/kvm`, VT-x or AMD-V turned on in the BIOS); in a Proxmox container, pass `/dev/kvm` through or run Homeio in a VM
- **App hardware**: some templates need specific hardware (e.g. a Raspberry Pi GPU); edit the compose file to remove optional hardware requirements

<details>
<summary><strong>Experimental features</strong></summary>

- **Shutdown**: shuts down the OS from the UI; you need physical access to power it back on
- **Factory reset**: wipes all Homeio data; irreversible
- **Self-update rollback**: restores the previous version when an update fails; not tested under every failure scenario

</details>

---

## Development

**Requirements:** Node.js 22.x, npm, PostgreSQL

```bash
npm install
cp .env.example .env.local
createdb home_server
npm run db:init
npm run dev
```

Open `http://localhost:3000`. It routes to `/register` if no users exist.

```bash
npm run test        # Run tests
npm run lint        # ESLint
npm run build       # Production build
npm run db:migrate  # Run migrations
npm run db:reset    # Reset database (destructive)
```

## Telemetry

In production, Homeio sends a small anonymous ping to `https://homeio.app/api/stats` a minute after startup and then every 12 hours. It tells us how many servers are running and which versions they are on, and the totals are public at [homeio.app/stats](https://homeio.app/stats).

<details>
<summary><strong>What is sent, and how to opt out</strong></summary>

What is sent: a random instance UUID (generated once, stored in your local database), the Homeio version, the CPU architecture, the OS platform, whether it runs in Docker, whether Remote access is set up (yes or no, never your address), and, outside Docker, the Linux distribution and its version from `/etc/os-release` (for example `debian` `12`). Inside a container that file describes the image, not your machine, so it is not sent. That is the whole payload; see `lib/server/modules/telemetry/service.ts`. Your IP address is used only to rate-limit the endpoint and is never stored. No usernames, file paths, app names or hardware details are sent.

To opt out, turn off **Settings → Advanced → Usage Stats**, or set `HOMEIO_TELEMETRY=false` in your environment, which also locks the setting off. Demo mode and development builds never send anything.

</details>

## Support Homeio

Homeio is open source and built for the homelab and self-hosting community. If you find it useful:

<p>
  <a href="https://github.com/sponsors/doctor-io"><img src="https://img.shields.io/badge/Sponsor-doctor--io-ea4aaa?style=for-the-badge&logo=githubsponsors&logoColor=white" alt="Sponsor on GitHub" /></a>
  <a href="https://buymeacoffee.com/doctor.io"><img src="https://img.shields.io/badge/Buy%20me%20a%20coffee-doctor.io-ffdd00?style=for-the-badge&logo=buymeacoffee&logoColor=black" alt="Buy Me a Coffee" /></a>
</p>

- Join the [Discord](https://discord.gg/KFzTbRbex3) for help, app configs and ideas
- Contribute code or ideas, see [CONTRIBUTING.md](./CONTRIBUTING.md)
- Star the repo and share Homeio with the homelab community

<a href="https://www.opensourcealternatives.to"><img src="https://www.opensourcealternatives.to/badge-osa.svg" alt="Listed on Open Source Alternatives" /></a>

## Acknowledgements

Thanks to the [LINUX DO](https://linux.do) community for sharing and feedback.

## License

Homeio is free and open source software, licensed under the [GNU Affero General Public License v3.0](./LICENSE) (AGPL-3.0).

- **Use it anywhere**: at home, at work, on as many servers as you like, and change it however you want.
- **Share what you change**: if you distribute a modified Homeio, or run a modified version as a service for other people, you must publish your changes under the AGPL-3.0 as well. Nobody can turn Homeio into a closed product.

License history: versions up to and including 1.9.5 are MIT, 1.9.6 and 1.9.7 are under the Business Source License 1.1, and 1.10.0 onward is AGPL-3.0. Each release stays under the license it shipped with.
