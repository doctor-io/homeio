#!/usr/bin/env node
/**
 * The next release version, from the commit types since the last stable tag:
 * a breaking change (`feat!:` or `BREAKING CHANGE:`) bumps the major, a `feat`
 * the minor, a `fix`/`perf`/`revert` the patch. chore, docs, ci, build and
 * test alone are no release.
 *
 *   node scripts/next-version.mjs            → 2.1.0
 *   node scripts/next-version.mjs --beta     → 2.1.0-beta.N (next free N)
 *   add --write to set it in package.json and package-lock.json
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const TYPE = /^(\w+)(\([^)]*\))?(!)?:/;

export function bumpFor(messages) {
  let bump = null;
  for (const message of messages) {
    const match = message.match(TYPE);
    if ((match && match[3]) || /^BREAKING[ -]CHANGE:/m.test(message)) return "major";
    const type = match?.[1];
    if (type === "feat") bump = "minor";
    else if (!bump && ["fix", "perf", "revert"].includes(type)) bump = "patch";
  }
  return bump;
}

export function nextVersion(base, messages, existingTags = [], beta = false) {
  const bump = bumpFor(messages);
  if (!bump) return null;
  let [major, minor, patch] = base.replace(/^v/, "").split(/[.-]/).map(Number);
  if (bump === "major") [major, minor, patch] = [major + 1, 0, 0];
  else if (bump === "minor") [minor, patch] = [minor + 1, 0];
  else patch += 1;
  const version = `${major}.${minor}.${patch}`;
  if (!beta) return version;
  const taken = existingTags
    .map((tag) => tag.match(new RegExp(`^v${version.replaceAll(".", "\\.")}-beta\\.(\\d+)$`))?.[1])
    .filter(Boolean)
    .map(Number);
  return `${version}-beta.${Math.max(0, ...taken) + 1}`;
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const beta = process.argv.includes("--beta");
  const base = git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", "--exclude", "*-*");
  const messages = git("log", `${base}..HEAD`, "--no-merges", "--format=%B%x00")
    .split("\0")
    .map((message) => message.trim())
    .filter(Boolean);
  const version = nextVersion(base, messages, git("tag", "--list", "v*").split("\n"), beta);
  if (!version) {
    console.error(`Nothing to release since ${base}: no feat, fix, perf or revert commit.`);
    process.exit(1);
  }
  if (process.argv.includes("--write")) {
    execFileSync("npm", ["version", version, "--no-git-tag-version", "--allow-same-version"], {
      stdio: "ignore",
    });
  }
  console.log(version);
}
