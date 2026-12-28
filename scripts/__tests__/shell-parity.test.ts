import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

/**
 * install.sh and update.sh each carry their own copy of the same helpers, and
 * that is not going to change: both are fetched and piped straight into bash,
 * so neither can `source` a shared file that is not on the machine yet.
 *
 * What can change is whether the copies stay the same. They had not. Seven of
 * the eight shared functions had drifted — different wording, different error
 * handling, and in one case different behaviour: a missing upload-server source
 * aborted an install and was shrugged off by an update. Nobody decided that; it
 * is what two copies do when they are edited a year apart.
 *
 * So the duplication is allowed and the divergence is not. Change a function
 * here and this test tells you about the other copy.
 */

const SCRIPTS = path.join(process.cwd(), "scripts");

const SHARED_FUNCTIONS = [
  "print_status",
  "print_warn",
  "print_error",
  "command_exists",
  "require_root",
  "install_go",
  "build_upload_server",
  "ensure_heic_tool",
  "ensure_security_dependencies",
  "install_update_resume_unit",
  "skip_unused_network_wait",
] as const;

/** The body of a top-level `name() { … }`, from the declaration to its closing brace. */
function extractFunction(source: string, name: string): string | null {
  const start = source.indexOf(`${name}() {`);
  if (start === -1) return null;

  let depth = 0;
  for (let index = source.indexOf("{", start); index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }

  return null;
}

describe("the maintenance page", () => {
  const MAINTENANCE_PAGE = path.join(
    "packages", "os", "overlay-common", "var", "lib",
    "homeio-maintenance", "__homeio_unavailable.html",
  );

  it("ships as a file both scripts copy, rather than a heredoc in each", async () => {
    const [install, update, page] = await Promise.all([
      readFile(path.join(SCRIPTS, "install.sh"), "utf8"),
      readFile(path.join(SCRIPTS, "update.sh"), "utf8"),
      readFile(path.join(process.cwd(), MAINTENANCE_PAGE), "utf8"),
    ]);

    expect(page).toContain("<!doctype html>");

    // Both scripts point at the same file, and neither carries the page again.
    for (const [name, script] of [["install.sh", install], ["update.sh", update]] as const) {
      expect(script, `${name} should copy the shipped page`).toContain(
        "packages/os/overlay-common/var/lib/homeio-maintenance/__homeio_unavailable.html",
      );
      expect(script, `${name} still embeds an HTML document`).not.toMatch(/<!doctype html>/i);
    }
  });
});

describe("the nginx upload route", () => {
  // The sign-in check gets the upload's Content-Length too: with a limit there, nginx answers 500.
  it.each(
    ["install.sh", "update.sh"].flatMap((name) => ["/api/v1/files/upload", "/__homeio_upload_authorize"].map((route) => [name, route])),
  )("%s sets no size limit on %s, so one file can pass 10 GB", async (name, route) => {
    const script = await readFile(path.join(SCRIPTS, name), "utf8");
    const start = script.indexOf(`location = ${route} {`);
    const block = script.slice(start, script.indexOf("}", start));

    expect(start).toBeGreaterThan(-1);
    expect(block).toContain("client_max_body_size 0;");
  });
});

describe("the ports an update uses", () => {
  /** What update.sh settles on, run for real up to the line that uses the app port. */
  async function portsOf(files: { nginx?: string; env?: string }, env: Record<string, string> = {}) {
    const root = await mkdtemp(path.join(os.tmpdir(), "homeio-ports-"));
    try {
      await mkdir(path.join(root, "nginx/sites-available"), { recursive: true });
      if (files.nginx) await writeFile(path.join(root, "nginx/sites-available/home-server.conf"), files.nginx);
      if (files.env) await writeFile(path.join(root, ".env"), files.env);
      const script = (await readFile(path.join(SCRIPTS, "update.sh"), "utf8")).replaceAll("/etc/nginx", path.join(root, "nginx"));
      const head = script.slice(0, script.indexOf("HOMEIO_HEALTHCHECK_RETRIES="));
      const { stdout } = await promisify(execFile)("bash", ["-c", `${head}\necho "$PUBLIC_PORT $APP_PORT"`], {
        env: { PATH: process.env.PATH!, NODE_ENV: "test", HOMEIO_INSTALL_DIR: root, ...env },
      });
      return stdout.trim();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  const nginx = "server {\n    listen 8097;\n    listen [::]:8097;\n}\n";

  it("keeps the ones chosen at install", async () => {
    expect(await portsOf({ nginx, env: "# Server\nPORT=13000\nPG_PORT=5432\n" })).toBe("8097 13000");
  });
  it("lets the command line change them", async () => {
    expect(await portsOf({ nginx }, { HOMEIO_PUBLIC_PORT: "8080", HOMEIO_APP_PORT: "14000" })).toBe("8080 14000");
  });
  it("falls back to 80 and 12026", async () => {
    expect(await portsOf({})).toBe("80 12026");
  });
});

describe("the version update.sh picks on its own", () => {
  const RELEASES = ["v2.2.0-beta.4", "v2.1.5", "v2.2.0-beta.10", "v2.1.4"];

  /** resolve_repo_ref run for real, with GitHub and the database faked. */
  async function pick({ installed, saved = "stable", releases = RELEASES }: { installed: string; saved?: string; releases?: string[] }) {
    const root = await mkdtemp(path.join(os.tmpdir(), "homeio-channel-"));
    try {
      const json = (tags: string[]) => tags.map((tag) => `    "tag_name": "${tag}",`).join("\n");
      await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "homeio", version: installed }, null, 2));
      await writeFile(path.join(root, ".env"), "DATABASE_URL=postgresql://fake\n");
      await writeFile(path.join(root, "all"), json(releases));
      await writeFile(path.join(root, "latest"), json(["v2.1.5"]));
      const script = await readFile(path.join(SCRIPTS, "update.sh"), "utf8");
      const { stdout } = await promisify(execFile)("bash", ["-c", `${script.slice(0, script.lastIndexOf('main "$@"'))}
        curl() { case "$*" in *releases/latest*) cat "${root}/latest" ;; *) cat "${root}/all" ;; esac; }
        psql() { echo "${saved}"; }
        resolve_repo_ref >/dev/null; echo "$REPO_BRANCH"`], {
        env: { PATH: process.env.PATH!, NODE_ENV: "test", HOMEIO_INSTALL_DIR: root },
      });
      return stdout.trim();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  it("is the latest stable on the Stable channel", async () => {
    expect(await pick({ installed: "2.1.4" })).toBe("v2.1.5");
  });
  it("is the newest beta when Beta is chosen in Settings, or a beta is installed", async () => {
    expect(await pick({ installed: "2.1.5", saved: "beta" })).toBe("v2.2.0-beta.10");
    expect(await pick({ installed: "2.2.0-beta.4" })).toBe("v2.2.0-beta.10");
  });
  it("is the stable version once it is out, not its betas", async () => {
    expect(await pick({ installed: "2.2.0-beta.4", releases: [...RELEASES, "v2.2.0"] })).toBe("v2.2.0");
  });
  it("stops rather than put an older version over a beta", async () => {
    await expect(pick({ installed: "2.2.0-beta.4", releases: [] })).rejects.toThrow("Nothing was changed");
  });
});

describe("install.sh and update.sh shared helpers", () => {
  it.each(SHARED_FUNCTIONS)("%s is identical in both scripts", async (name) => {
    const [install, update] = await Promise.all([
      readFile(path.join(SCRIPTS, "install.sh"), "utf8"),
      readFile(path.join(SCRIPTS, "update.sh"), "utf8"),
    ]);

    const fromInstall = extractFunction(install, name);
    const fromUpdate = extractFunction(update, name);

    expect(fromInstall, `${name} is missing from install.sh`).not.toBeNull();
    expect(fromUpdate, `${name} is missing from update.sh`).not.toBeNull();

    // Byte for byte. "Nearly the same" is how they got here.
    expect(fromUpdate).toBe(fromInstall);
  });
});

describe("the start of the server", () => {
  it("only waits for systemd-networkd when it has an interface to bring up", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "homeio-boot-"));
    try {
      const body = extractFunction(await readFile(path.join(SCRIPTS, "update.sh"), "utf8"), "skip_unused_network_wait");
      expect(body).not.toBeNull();
      await promisify(execFile)("bash", [
        "-c",
        `set -euo pipefail; systemctl() { :; }\n${body!.replaceAll("/etc/systemd/system/", `${root}/`)}\nskip_unused_network_wait`,
      ]);
      const dropIn = await readFile(path.join(root, "systemd-networkd-wait-online.service.d/10-homeio.conf"), "utf8");
      // "|" makes them alternatives: one of the two is enough to wait.
      expect(dropIn.trim().split("\n")).toEqual([
        "[Unit]",
        "ConditionPathExistsGlob=|/etc/systemd/network/*.network",
        "ConditionPathExistsGlob=|/run/systemd/network/*.network",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // An update started from Homeio runs the old update.sh, then the new one with --system-only.
  it.each([
    ["install.sh", "deploy_os_configs"],
    ["update.sh", "system_only"],
    ["update.sh", "main"],
  ])("%s puts it in place in %s", async (name, caller) => {
    const body = extractFunction(await readFile(path.join(SCRIPTS, name), "utf8"), caller);
    expect(body).toMatch(/^\t+skip_unused_network_wait$/m);
  });
});

describe("the .env file", () => {
  const mode = async (file: string) => (await stat(file)).mode & 0o777;

  it("is written for root only, and an update closes the one older versions left open", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "homeio-env-"));
    try {
      const env = path.join(dir, ".env");
      const backups = path.join(dir, "releases");
      const copy = path.join(backups, "20261218-005639", ".env");
      const run = async (script: string, ...functions: string[]) => {
        const source = await readFile(path.join(SCRIPTS, script), "utf8");
        const bodies = functions.map((name) => extractFunction(source, name)).join("\n");
        await promisify(execFile)("bash", ["-c", `set -euo pipefail; umask 022; print_status() { :; }\n${bodies}\n${functions.at(-1)}`], {
          env: { PATH: process.env.PATH, ENV_FILE: env, INSTALL_DIR: dir, APP_PORT: "12026", HOMEIO_BACKUP_ROOT: backups } as unknown as NodeJS.ProcessEnv,
        });
      };

      await run("install.sh", "create_env_file");
      expect(await readFile(env, "utf8")).toContain("AUTH_SESSION_SECRET=");
      expect(await mode(env)).toBe(0o600);

      await chmod(env, 0o644);
      await run("update.sh", "protect_env_files");
      expect(await mode(env)).toBe(0o600);

      await mkdir(path.dirname(copy), { recursive: true });
      await writeFile(copy, "AUTH_SESSION_SECRET=x\n", { mode: 0o644 });
      await run("update.sh", "protect_env_files");
      expect(await mode(copy)).toBe(0o600);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
