# Installation compatibility: Homeio 2.1.3

These are observed results from fresh, isolated virtual machines, tested on 26 December 2026. They are **not** a comprehensive support certification or a hardware performance benchmark. All tests had Homeio telemetry disabled before first startup. Registration, store operations and login were exercised through HTTP endpoints; app reachability was checked from the host. No physical Raspberry Pi, nested KVM, USB disk, RAID, backup restore, remote tunnel or browser interaction was validated.

## Results

| Distribution | Architecture | Install mode | Fresh install, registration, store app | Reboot and persistent app | Notes |
|---|---|---|---|---|---|
| Debian 12 (Bookworm), official genericcloud | ARM64 | Native, release v2.1.3 | Pass | Pass with boot-delay caveat | 120-second systemd-networkd-wait-online timeout; see below |
| DietPi 10.10.2 (Debian 13), official UTM image | ARM64 | Docker Compose, release v2.1.3 | Pass | Pass | Uptime Kuma remained reachable after VM reboot |
| Ubuntu 24.04 LTS | ARM64 | Native | Pass | Pass with boot-delay caveat | Same 120-second systemd-networkd-wait-online timeout |
| Debian / Ubuntu / DietPi | x86-64 | Native or Docker as applicable | Not tested in this run | Not tested | No x86-64 result claimed |
| Raspberry Pi OS | ARM64 | Native or Docker | Not tested in this run | Not tested | A virtual ARM64 machine is not a physical Pi |

## Native Debian 12 ARM64

- Official Debian 12 genericcloud arm64 image, verified against the published SHA-512 checksum; QEMU with hardware acceleration, 3 vCPUs, 6 GiB RAM and 40 GiB thin-provisioned storage.
- Kernel 6.1.0-59-cloud-arm64, Homeio Git tag `v2.1.3` (commit `a13b655b5dc82af5d0d2865a5c6f0eadc16d64c4`), Docker 29.10.2, Docker Compose v5.8.1.
- The unmodified release installer finished with exit code 0 in about 2m 9s in this one environment. All six expected systemd services were active: Homeio, PostgreSQL, Docker, Nginx, upload helper and D-Bus helper.
- Nginx exposed the registration page and health endpoint. Account creation returned HTTP 201; a second registration returned HTTP 403. The terminal user configuration was the installer account (`tester`), not root.
- Uptime Kuma was found in the default store and installed via the real store API (HTTP 202, operation status success). The app's HTTP page was reachable from the host and the container was healthy (`louislam/uptime-kuma:2.5.13`).
- A real reboot changed the boot ID. All six services recovered, login returned HTTP 200, Uptime Kuma remained listed as installed and its HTTP page was reachable.

### Known reboot delay on this Debian cloud image

The native installer deploys a netplan overlay setting `renderer: NetworkManager`. The cloud image retained the enabled `systemd-networkd-wait-online.service`, alongside `NetworkManager-wait-online.service`. On the first post-install reboot, networkd had no managed links, so the former service failed after approximately 120 seconds; NetworkManager then acquired DHCP and all Homeio services started. Guest startup reported 126.164 seconds by `systemd-analyze time`.

In this **single-interface lab VM only**, we confirmed that its effective netplan configuration used NetworkManager for all interfaces and that `networkctl list` showed no networkd-managed links. Disabling just the obsolete waiter (`sudo systemctl disable systemd-networkd-wait-online.service`) while retaining NetworkManager's waiter reduced reported guest startup to 5.676 seconds on another reboot. Login, telemetry opt-out, app listing and app reachability all passed again.

Do **not** apply this workaround indiscriminately to a server with mixed renderers, custom networkd units, or networkd-managed links. No installer fix is shipped by this report. A general fix requires preserving existing network configuration and checking renderer ownership before changing wait-online services.

## DietPi 10.10.2 ARM64 (Docker)

- Official DietPi UTM ARM64 image, verified against its published SHA-256 checksum; 2 vCPUs, 3 GiB RAM, 24 GiB sparse disk, shared/NAT network. DietPi updated from 10.9.3 to 10.10.2 on first boot.
- Docker 29.10.2, Compose v5.8.1. Used the published v2.1.3 Compose file, unique credentials and a Compose override setting `HOMEIO_TELEMETRY=false`.
- Homeio and PostgreSQL healthy; registration HTTP 201; store search and app install operation succeeded; Uptime Kuma 2.5.13 reachable over the test network. After a VM reboot all three containers were healthy, login succeeded and the installed app remained listed and accessible.
- Docker deployment was tested; the native installer was **not** run on DietPi. It changes network configuration, so native compatibility is not claimed.

## Native Ubuntu 24.04.5 LTS ARM64

- Official Ubuntu 24.04 LTS release arm64 cloud image, SHA-256 verified; QEMU with hardware acceleration, 3 vCPUs, 6 GiB RAM and 40 GiB thin-provisioned storage.
- Kernel 6.8.0-155-generic, Homeio Git tag `v2.1.3` (same commit as Debian), Docker 29.10.2, Docker Compose v5.8.1.
- The unmodified release installer completed in approximately 2m 19s (exit code 0). All six expected systemd services were active. The health endpoint and registration page responded; registration returned HTTP 201 and a second registration HTTP 403. The terminal user configuration was the installer account.
- Found and installed Uptime Kuma 2.5.13 using the real store API; operation succeeded, container healthy, app HTTP page accessible.
- A real reboot changed the boot ID. The same 120-second networkd waiter timeout occurred: NetworkManager started afterward, acquired DHCP, and all services recovered. Account login and app persistence passed. `systemd-analyze time` reported 126.085 seconds.
- With all interfaces managed by NetworkManager in this dedicated VM, disabling only the stale networkd waiter (keeping NetworkManager's waiter) reduced guest startup to 6.534 seconds. The health endpoint, login, telemetry opt-out, installed app listing and Uptime Kuma page all passed after the second reboot. No change was made to Homeio's release installer itself.

Both native VMs were shut down after testing. These one-run timing observations illustrate a boot-delay defect, not a general performance claim.

## Repeat the test safely

Use only a disposable VM or fresh test server, not a production host: Homeio's native installer changes host configuration and service state. For native installations, pin the release and ensure telemetry is off before the application starts, for example use the service drop-in below in the test VM before running the installer:

```bash
sudo mkdir -p /etc/systemd/system/home-server.service.d
printf '[Service]\nEnvironment=HOMEIO_TELEMETRY=false\n' |
  sudo tee /etc/systemd/system/home-server.service.d/10-no-telemetry.conf >/dev/null
sudo systemctl daemon-reload
curl -fsSL https://raw.githubusercontent.com/doctor-io/homeio/v2.1.3/scripts/install.sh -o install-homeio.sh
# Inspect the downloaded script first.
sudo env HOMEIO_REPO_BRANCH=v2.1.3 HOMEIO_TELEMETRY=false bash install-homeio.sh
```

For Docker deployments use the [release Compose file](https://github.com/doctor-io/homeio/blob/v2.1.3/docker-compose.yml), a unique session secret and database credentials, and a Compose override setting the Homeio service's `HOMEIO_TELEMETRY` environment variable to the string `"false"`.

Check health, open registration, confirm only one account can be created, verify the telemetry settings are disabled, find and install Uptime Kuma from the store, and ensure the app responds from another machine. Save the original boot ID, reboot the test VM, confirm the ID changed, check service/container health, log in again and verify the app is still installed and reachable. Record the version, architecture, installation mode and any caveats for every run. Do not equate this smoke test with complete feature coverage.
