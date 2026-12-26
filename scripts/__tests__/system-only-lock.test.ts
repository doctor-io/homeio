import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPTS = path.join(process.cwd(), "scripts");
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "homeio-lock-"));
  await writeFile(path.join(dir, "package.json"), '{\n  "version": "2.0.0",\n}\n');
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** Runs system_only with every step stubbed; `whileWaiting` is what the other script does meanwhile. */
async function systemOnly({ busy, whileWaiting = ":" }: { busy: boolean; whileWaiting?: string }) {
  const source = await readFile(path.join(SCRIPTS, "update.sh"), "utf8");
  const pick = (name: string) => new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, "m").exec(source)![0];
  const steps = [...pick("system_only").matchAll(/^\t(\w*_\w+)$/gm)].map((match) => match[1]);
  const script = [
    "set -euo pipefail",
    `INSTALL_DIR='${dir}' SYSTEM_VERSION_FILE='${dir}/system-version' UPDATE_LOCK_FILE='${dir}/lock'`,
    "print_status() { echo \"$1\"; }",
    ...steps.filter((step) => step !== "mark_system_version").map((step) => `${step}() { echo "step ${step}"; }`),
    `flock() { if [[ "$1" == "-n" ]]; then ${busy ? "return 1" : "return 0"}; fi; ${whileWaiting}; }`,
    pick("installed_version"),
    pick("mark_system_version"),
    pick("system_only"),
    "system_only",
  ].join("\n");
  const { stdout } = await promisify(execFile)("bash", ["-c", script]);
  return { changed: stdout.includes("step configure_reverse_proxy"), marker: await readFile(path.join(dir, "system-version"), "utf8") };
}

describe("update.sh --system-only", () => {
  it("applies the system part when nothing else runs", async () => {
    expect(await systemOnly({ busy: false })).toEqual({ changed: true, marker: "2.0.0\n" });
  });

  it("changes nothing when the install it waited for did the work", async () => {
    const whileWaiting = 'echo 2.0.0 > "${SYSTEM_VERSION_FILE}"';
    expect(await systemOnly({ busy: true, whileWaiting })).toEqual({ changed: false, marker: "2.0.0\n" });
  });

  it("still does the work when an older updater left it behind", async () => {
    expect(await systemOnly({ busy: true })).toEqual({ changed: true, marker: "2.0.0\n" });
  });

  it("shares its lock with install.sh, taken before the first change", async () => {
    const install = await readFile(path.join(SCRIPTS, "install.sh"), "utf8");
    const lock = "${HOMEIO_UPDATE_LOCK_FILE:-/run/lock/homeio-update.lock}";
    expect(await readFile(path.join(SCRIPTS, "update.sh"), "utf8")).toContain(lock);
    expect(install).toContain(lock);
    const main = install.slice(install.indexOf("\nmain() {"));
    expect(main.indexOf("take_update_lock")).toBeGreaterThan(-1);
    expect(main.indexOf("take_update_lock")).toBeLessThan(main.indexOf("configure_hostname"));
  });
});
