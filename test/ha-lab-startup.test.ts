import { readFileSync, copyFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

it("waits for PostgreSQL TCP and explicitly ships the local runtime dependency", () => {
  for (const file of ["docker-compose.yml", "compose.ha-test.yml"]) {
    expect(readFileSync(file, "utf8")).toContain("pg_isready -h 127.0.0.1");
  }
  const dockerfile = readFileSync("Dockerfile", "utf8");
  expect(dockerfile).toContain("COPY --from=builder /app/packages/server-only ./packages/server-only");
  expect(dockerfile).toContain('require("server-only")');
});

const bash = spawnSync("bash", ["--version"], { stdio: "ignore" }).status === 0;
describe.skipIf(!bash || process.platform === "win32")("isolated Compose lab helper", () => {
  function run(mode: string) {
    const root = mkdtempSync(join(tmpdir(), "ha-lab-script-"));
    try {
      const scripts = join(root, "scripts"), bin = join(root, "bin");
      mkdirSync(scripts); mkdirSync(bin);
      copyFileSync("scripts/ha-test-lab.sh", join(scripts, "ha-test-lab.sh"));
      writeFileSync(join(bin, "docker"), `#!/usr/bin/env bash
case "$*" in
  "compose version"|"image inspect "*) exit 0 ;;
  *" up -d --wait "*) [[ "$TEST_MODE" != fail ]] || exit 17 ;;
  *" logs "*) echo "standby startup failed: postgresql://placeholder@127.0.0.1/test" ;;
  *" ps -a") echo "preserved container status" ;;
  *" ps -q "*) echo "container-id" ;;
  "inspect --format "*) echo "172.20.0.2" ;;
  *" port primary 3000") echo "127.0.0.1:18046" ;;
  *" port standby 3000") [[ "$TEST_MODE" != public ]] && echo "127.0.0.1:18047" || echo "0.0.0.0:18047" ;;
esac
`);
      chmodSync(join(bin, "docker"), 0o700);
      return spawnSync("bash", [join(scripts, "ha-test-lab.sh"), "start"], {
        cwd: root, env: { ...process.env, PATH: bin + ":" + process.env.PATH, TEST_MODE: mode },
        encoding: "utf8", timeout: 10_000,
      });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }

  it("preserves the failed exit code and captures sanitized startup logs before teardown", () => {
    const result = run("fail");
    expect(result.status).toBe(17);
    expect(result.stdout).toContain("preserved container status");
    expect(result.stdout).toContain("standby startup failed: [redacted database URL]");
    expect(result.stdout).not.toContain("postgresql://");
  });
  it("uses actual loopback ports rather than potentially unrelated default ports", () => {
    const result = run("custom");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Primary: http://127.0.0.1:18046");
    expect(result.stdout).toContain("Standby: http://127.0.0.1:18047");
  });
  it("refuses a non-loopback published address", () => {
    const result = run("public");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("must publish only on IPv4 loopback");
  });
});
