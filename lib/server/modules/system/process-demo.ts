import "server-only";

import type { ProcessInfo, ProcessListResponse } from "@/lib/shared/contracts/processes";

/** name, user, command, base CPU %, memory MiB, threads */
type DemoProcess = [string, string, string, number, number, number];

const DEMO_PROCESSES: DemoProcess[] = [
  ["systemd", "root", "/sbin/init", 0.05, 12, 1],
  ["systemd-journal", "root", "/usr/lib/systemd/systemd-journald", 0.1, 48, 1],
  ["sshd", "root", "sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups", 0, 9, 1],
  ["dockerd", "root", "/usr/bin/dockerd -H fd:// --containerd=/run/containerd/containerd.sock", 0.9, 96, 18],
  ["containerd", "root", "/usr/bin/containerd", 0.4, 52, 14],
  ["postgres", "postgres", "/usr/lib/postgresql/16/bin/postgres -D /var/lib/postgresql/16/main", 0.6, 180, 1],
  ["node", "homeio", "node dist-server/server.js", 2.1, 236, 11],
  ["jellyfin", "jellyfin", "/jellyfin/jellyfin --datadir /config --cachedir /cache --ffmpeg /usr/lib/jellyfin-ffmpeg/ffmpeg", 6.5, 612, 32],
  ["ffmpeg", "jellyfin", "/usr/lib/jellyfin-ffmpeg/ffmpeg -analyzeduration 200M -i /media/movies/demo.mkv -c:v h264_v4l2m2m", 18, 344, 9],
  ["php-fpm", "www-data", "php-fpm: pool www", 1.4, 148, 1],
  ["apache2", "www-data", "apache2 -DFOREGROUND", 0.3, 64, 1],
  ["vaultwarden", "vaultwarden", "/vaultwarden", 0.1, 38, 6],
  ["pihole-FTL", "pihole", "/usr/bin/pihole-FTL -f", 0.8, 72, 9],
  ["grafana", "grafana", "grafana server --homepath=/usr/share/grafana --config=/etc/grafana/grafana.ini", 0.7, 165, 14],
  ["portainer", "root", "/portainer", 0.2, 58, 10],
  ["redis-server", "redis", "redis-server *:6379", 0.3, 22, 5],
  ["smbd", "root", "/usr/sbin/smbd --foreground --no-process-group", 0, 31, 1],
  ["tailscaled", "root", "/usr/sbin/tailscaled --state=/var/lib/tailscale/tailscaled.state", 0.2, 44, 12],
  ["cron", "root", "/usr/sbin/cron -f", 0, 3, 1],
  ["chronyd", "_chrony", "/usr/sbin/chronyd -F 1", 0, 4, 1],
];

const KERNEL_THREADS = ["kthreadd", "ksoftirqd/0", "kworker/0:1-events", "kswapd0", "jbd2/sda1-8", "kworker/u8:2-flush"];

/** A believable server for the public demo, so it never shows the demo host's own processes. */
export function createDemoProcessList(now = Date.now()): ProcessListResponse {
  const memoryTotalBytes = 16 * 1024 ** 3;
  const wave = (seed: number) => 0.65 + 0.35 * Math.sin(now / 4_000 + seed * 1.7);

  const processes: ProcessInfo[] = [
    ...KERNEL_THREADS.map((name, i): ProcessInfo => ({
      pid: i === 0 ? 2 : 10 + i,
      ppid: i === 0 ? 0 : 2,
      name,
      command: "",
      user: "root",
      state: i === 2 ? "I" : "S",
      threads: 1,
      cpuPercent: i === 2 ? Math.round(wave(i) * 20) / 100 : 0,
      memoryBytes: 0,
      memoryPercent: 0,
      containerId: null,
      kernelThread: true,
    })),
    ...DEMO_PROCESSES.map(([name, user, command, cpu, memoryMiB, threads], i): ProcessInfo => {
      const memoryBytes = Math.round(memoryMiB * 1024 ** 2 * (0.97 + 0.03 * wave(i + 3)));
      return {
        pid: i === 0 ? 1 : 300 + i * 137,
        ppid: i === 0 ? 0 : 1,
        name,
        command,
        user,
        state: cpu > 5 ? "R" : "S",
        threads,
        cpuPercent: Math.round(cpu * wave(i) * 100) / 100,
        memoryBytes,
        memoryPercent: Math.round((memoryBytes / memoryTotalBytes) * 10_000) / 100,
        containerId: null,
        kernelThread: false,
      };
    }),
  ];

  return {
    available: true,
    unavailableReason: null,
    inContainer: false,
    sampledAt: new Date(now).toISOString(),
    cpuCount: 4,
    memoryTotalBytes,
    totals: {
      processes: processes.length,
      running: processes.filter((p) => p.state === "R").length,
      threads: processes.reduce((sum, p) => sum + p.threads, 0),
      cpuPercent: Math.round(processes.reduce((sum, p) => sum + p.cpuPercent, 0) * 100) / 100,
      memoryBytes: processes.reduce((sum, p) => sum + p.memoryBytes, 0),
    },
    processes,
  };
}
