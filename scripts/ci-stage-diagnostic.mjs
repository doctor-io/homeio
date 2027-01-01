import {spawnSync} from "node:child_process";
const [markers,...cmd]=process.argv.slice(2);
if(markers!=="7"){const r=spawnSync(cmd[0],cmd.slice(1),{stdio:"inherit",env:process.env});process.exit(r.status??1)}
const r=spawnSync(cmd[0],cmd.slice(1),{env:process.env,encoding:"utf8",maxBuffer:50*1024*1024});
process.stdout.write(r.stdout||"");process.stderr.write(r.stderr||"");
if(r.status!==0){const out=((r.stdout||"")+(r.stderr||"")).toLowerCase();const keys=["password authentication","econnrefused","enotfound","already exists","does not exist","syntax error","permission denied","connection terminated","timeout","interactive","prompt","fatal","error"];const ki=keys.findIndex(k=>out.includes(k));Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,(ki+2)*10000);process.exit(r.status??1)}
