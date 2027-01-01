import {spawnSync} from "node:child_process";
const [markers,...cmd]=process.argv.slice(2);
const r=spawnSync(cmd[0],cmd.slice(1),{stdio:"inherit",env:process.env,shell:false});
if(r.status===0){const s={3:0,7:20,9:40,5:60}[markers]||0; if(s)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,s*1000);}
if(r.status!==0)process.exit(r.status??1);
