import {spawnSync} from "node:child_process";
const [markers,...cmd]=process.argv.slice(2);
console.log(`::warning file=ci-stage-start-${markers}.txt,line=1::stage-start-${markers}`);
const r=spawnSync(cmd[0],cmd.slice(1),{stdio:"inherit",env:process.env,shell:false});
if(r.status===0)console.log(`::warning file=ci-stage-${markers}.txt,line=1::stage-ok-${markers}`);
if(r.status!==0){for(let i=0;i<Number(markers);i++)console.log(`::error title=ci-stage::marker=${i}`);process.exit(r.status??1)}
