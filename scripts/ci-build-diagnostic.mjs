// Temporary CI diagnostic: annotation text is not readable through the
// tools available here, but the annotation count is. Emit a distinctive
// number of error annotations per failing build stage. Remove once CI green.
import { spawnSync } from "node:child_process";

const stages = [
  ["prebuilt", 8, "node", ["scripts/prebuilt.mjs"]],
  ["next-build", 2, "npx", ["next", "build"]],
  ["typecheck", 4, "npm", ["run", "typecheck"]],
  ["build-server", 6, "npm", ["run", "build:server"]],
];

for (const [name, markers, command, args] of stages) {
  const result = spawnSync(command, args, { stdio: "inherit", env: process.env });
  if (name === "prebuilt") {
    if (result.status === 0) { console.log("::warning file=ci-stage-build.txt,line=1::stage-ok-build"); process.exit(0); }
    continue;
  }
  if (result.status !== 0) {
    for (let i = 0; i < markers; i += 1) {
      console.log(`::error title=ci-diagnostic-build::stage=${name} marker=${i}`);
    }
    process.exit(result.status ?? 1);
  }
}

console.log("::warning file=ci-stage-build.txt,line=2::stage-ok-build");
