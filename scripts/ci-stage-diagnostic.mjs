import {spawnSync} from "node:child_process";
const [markers,...cmd]=process.argv.slice(2);
console.log(`::warning file=ci-stage-start-${markers}.txt,line=1::stage-start-${markers}`);
const r=spawnSync(cmd[0],cmd.slice(1),{env:process.env,shell:false,encoding:"utf8",maxBuffer:50*1024*1024});
process.stdout.write(r.stdout||"");process.stderr.write(r.stderr||"");
if(r.status===0)console.log(`::warning file=ci-stage-${markers}.txt,line=1::stage-ok-${markers}`);
if(r.status!==0){
 const out=((r.stdout||"")+(r.stderr||"")).toLowerCase();
 const keys=["password","econnrefused","enotfound","timeout","already exists","does not exist","syntax","relation","column","permission","prompt","interactive","connection","fatal","error:"];
 const ki=keys.findIndex(k=>out.includes(k)); for(let i=0;i<ki+1;i++)console.log(`::warning file=ci-key-${i}.txt,line=1::key-${i}`);
 console.log(`::warning file=ci-outlen.txt,line=1::len-${Math.min(99,Math.floor(out.length/1000))}`);
 for(let i=0;i<Number(markers);i++)console.log(`::error title=ci-stage::marker=${i}`);
 process.exit(r.status??1)}
