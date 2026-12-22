// `npm run build` on a server: takes the build GitHub made for this release
// instead of compiling, which needs 2 GB of memory. Exits 1 when there is none
// to use, and the build then runs as before.
//
// It lives in `npm run build` because an in-app update runs the previous
// version's update.sh: this is the first step that comes from the new version.
// Only the install and update scripts set HOMEIO_REPO_BRANCH; CI, Docker and
// developers always compile.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

const RELEASES = "https://github.com/doctor-io/homeio/releases/download";

export async function takePrebuilt(dir, ref, fetchFile = fetch) {
  const { version } = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
  if (ref !== `v${version}`) return false;

  const temp = path.join(dir, ".prebuilt");
  let tar;
  let closed;
  try {
    // Named after the commit, so a build of other code is never found.
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
    const response = await fetchFile(`${RELEASES}/${ref}/homeio-build-${commit}.tar.gz`);
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);

    rmSync(temp, { recursive: true, force: true });
    mkdirSync(temp);
    tar = spawn("tar", ["-xzf", "-", "--no-same-owner", "-C", temp], { stdio: ["pipe", "ignore", "inherit"] });
    closed = once(tar, "close");
    closed.catch(() => {}); // No tar here: the pipeline below fails too.
    await pipeline(Readable.fromWeb(response.body), tar.stdin);
    const [code] = await closed;
    if (code !== 0 || !existsSync(path.join(temp, ".next/BUILD_ID")) || !existsSync(path.join(temp, "dist-server/server.js"))) {
      throw new Error("the download is incomplete");
    }

    for (const name of [".next", "dist-server"]) {
      rmSync(path.join(dir, name), { recursive: true, force: true });
      renameSync(path.join(temp, name), path.join(dir, name));
    }
    console.log(`Using the build published with ${ref}.`);
    return true;
  } catch (error) {
    console.log(`No published build to use (${error.message}); compiling here.`);
    return false;
  } finally {
    // After a cut download, tar is still writing in there.
    tar?.kill();
    await closed?.catch(() => {});
    rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit((await takePrebuilt(process.cwd(), process.env.HOMEIO_REPO_BRANCH)) ? 0 : 1);
}
