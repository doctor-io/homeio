import {spawnSync} from "node:child_process";
const [markers,...cmd]=process.argv.slice(2);
const r=spawnSync(cmd[0],cmd.slice(1),{stdio:"inherit",env:process.env,shell:false});
console.log(`stage ${markers} exit ${r.status}`);
