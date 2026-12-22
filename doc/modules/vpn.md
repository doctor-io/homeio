# VPN (WireGuard)

A WireGuard server built into Homeio, with a name for every installed app: `jellyfin.home.arpa` instead of `192.168.1.38:8096`.

## How it works

```
phone ──WireGuard (UDP 51820)──▶ homeio-vpn container (host network)
                                  ├─ homeio0  10.8.0.1/24   wg-quick
                                  └─ CoreDNS  10.8.0.1:53   <app>.home.arpa → 10.8.0.1, the rest upstream
jellyfin.home.arpa:80 ──▶ nginx (server install) / REDIRECT to 12026 (Docker) ──▶ Homeio app gate ──▶ app's port
```

- **One container**, `homeio-vpn`, created through the Docker API like cloudflared and remote access: `ghcr.io/linuxserver/wireguard` (pinned) for its `wg-quick`, `iptables` and `coredns`; its own init and peer generation are not used. It has `NetworkMode: host`, `NET_ADMIN`, `unless-stopped` and the `io.homeio.component` label.
- **Homeio's settings are the only state** (`settings.vpn_json`). `lib/server/modules/vpn/config.ts` turns them into `homeio0.conf`, the Corefile, the hosts file and each client's `.conf`, all as pure functions. The container gets them through its environment and is recreated whenever they change. At boot, `ensureVpn()` compares a hash of what this version generates with the container's `io.homeio.vpn-config` label and rebuilds when they differ (after an update, for instance).
- **App names** are `toSubdomain(appId)` + the suffix (default `home.arpa`; `.local` is refused, it belongs to mDNS). `upsertInstalledStack` and `deleteInstalledStackByAppId` rewrite the hosts file in the running container (`docker exec`), and CoreDNS reloads it within 5 s. Renaming an app keeps its address, because the address comes from the app id.
- **Routing to the app** reuses the app gate (`integrations/app-gate.ts`): `vpnGateHosts()` maps each name to its app, with access "anyone", since the tunnel already authenticated the device.
- **Upstream DNS**: the list in the settings, otherwise `127.0.0.1` when a Pi-hole or AdGuard app is installed, otherwise the host's own resolvers.
- **Firewall** (written by `serverRules()`; the rules are idempotent and removed by `PostDown`): accept the UDP port and input from `homeio0`, forward `homeio0` out with masquerade, and drop `homeio0 → homeio0` unless devices may talk to each other. The script uses the same iptables backend (legacy or nft) the host's Docker uses.
- **Clients**: split tunnel = the VPN subnet + the server's LAN subnets; full tunnel = `0.0.0.0/0, ::/0`. DNS is always `10.8.0.1`. Every peer has a preshared key, which adds a post-quantum layer on top of X25519.

### Ready for an upstream exit (next release)

Clients live on their own interface (`homeio0`), and every route and rule is written in `config.ts`. An exit through Mullvad or Proton becomes a second interface (`homeio-exit`) with its own routing table and a policy rule for `homeio0`'s subnet. Nothing in `homeio0` is hardcoded to the default route.

## Secrets

The server key, every client private key and every preshared key are sealed with `sealSecret` (AES-GCM keyed from `AUTH_SESSION_SECRET`). The API returns public keys only. A private key leaves the server only in `GET /api/v1/vpn/peers/:id/config` (`Cache-Control: no-store`). Status reads `wg show latest-handshakes` and `transfer`, never `dump`. Anyone with the Docker socket can read the container's environment, but that socket is already root on the host.

## API

| Method | Path | Body / answer |
|---|---|---|
| GET | `/api/v1/vpn` | `VpnStatus`: on/running/error, settings, endpoint, devices with handshake and rx/tx, app names |
| POST | `/api/v1/vpn` | turn on (pulls the image and starts the container) |
| DELETE | `/api/v1/vpn` | turn off (devices and settings are kept) |
| PUT | `/api/v1/vpn/settings` | `{port?, endpoint?, subnet?, suffix?, upstream?, peerToPeer?}` |
| POST | `/api/v1/vpn/peers` | `{name, tunnel: "split" \| "full"}` |
| PATCH | `/api/v1/vpn/peers/:id` | `{name?, disabled?, tunnel?}` |
| DELETE | `/api/v1/vpn/peers/:id` | |
| GET | `/api/v1/vpn/peers/:id/config` | the `.conf` file (the QR code is drawn in the browser from it) |

Errors are `VpnError` (`statusCode`, `code`): `vpn_failed` (with the reason taken from the container's log: no WireGuard in the kernel, NET_ADMIN refused, port in use), `secret_unreadable`, `no_endpoint`, `not_found`.

## Coexistence

- **Tailscale** uses `tailscale0` and `100.64.0.0/10`. That range is refused as a VPN subnet, and so is any LAN subnet of the server.
- **Cloudflare Tunnel and remote access** only dial out (Caddy listens on loopback 12480/12443), so nothing is shared.
- **Pi-hole or AdGuard** on `:53` is untouched: CoreDNS only binds `10.8.0.1`.

## Limits

- Plain http on `*.home.arpa`: no public CA signs that zone. WireGuard encrypts the traffic anyway.
- Needs WireGuard in the host kernel (Linux 5.6+, or the `wireguard` package). Docker Desktop on macOS or Windows is not supported.
- IPv4 inside the tunnel. A full tunnel also routes `::/0`, so IPv6 cannot leak around it.
- The public IP is detected once (api.ipify.org) when the VPN is turned on or its settings are saved. With a changing IP, type a DDNS name instead.
- Containers Homeio did not install get no name.

## User guide

1. **Settings › Network › VPN**: turn it on. On first start Homeio downloads the VPN image.
2. On your router, forward **UDP 51820** (or the port you chose) to this server.
3. **Add a device**: give it a name (for example "Phone") and choose *Homelab only* or *All traffic*.
4. On the phone, install the WireGuard app, tap **+ › Scan from QR code**, then scan the code Homeio shows. On a computer, download the `.conf` and import it.
5. Turn the tunnel on and open `http://jellyfin.home.arpa`. Every installed app answers at its own name, listed on the VPN page.
