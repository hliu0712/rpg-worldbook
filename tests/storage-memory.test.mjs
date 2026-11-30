import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { spawn } from "node:child_process";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";

if (process.argv[2] === "--child") {
  const dir = process.argv[3], db = await sqliteD1();
  const { payload, request } = JSON.parse(await readFile(join(dir, "fixture.json"), "utf8"));
  const owner = "site-owner", world_id = request.world_id;
  db.sql.prepare("INSERT INTO worldbook_heads VALUES (?, ?, '[]', ?, '[]', 10, 'fixture', '2026-11-03')").run(owner, JSON.stringify([world_id]), world_id);
  for (let part = 0; part * 300000 < payload.length; part++) db.sql.prepare("INSERT INTO worldbook_parts VALUES (?, 'world', ?, ?, ?)").run(owner, world_id, part, payload.slice(part * 300000, (part + 1) * 300000));
  db.sql.prepare("INSERT INTO worldbook_save_drafts VALUES ('draft-memory-v71', ?, ?, ?, ?, 'fixture', '[]', 2, 'submitting', '2026-11-03', '2026-11-03')").run(owner, world_id, request.mutation_id, JSON.stringify(request));
  const worker = (await import(new URL("../dist/server/index.js", import.meta.url))).default;
  let peakHeap = 0;
  const sample = () => { peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed); };
  const timer = setInterval(sample, 5); sample();
  const response = await worker.fetch(new Request("http://localhost/mcp", {method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream","mcp-protocol-version":"2025-11-25"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"save_story_draft",arguments:{draft_id:"draft-memory-v71",expected_version:2}}})}), {DB:db}, {waitUntil(){},passThroughOnException(){}});
  const receipt = (await response.json()).result;
  sample(); clearInterval(timer);
  assert.equal(receipt.structuredContent?.status, "saved", JSON.stringify(receipt));
  assert.equal(receipt.structuredContent.verified, true);
  assert.equal(db.sql.prepare("SELECT status FROM worldbook_save_drafts").get().status, "committed");
  assert.equal(db.sql.prepare("SELECT COUNT(*) AS n FROM worldbook_events WHERE mutation_id = ?").get(request.mutation_id).n, 1);
  assert.equal(db.reads, 3, "legacy scope probe, one full snapshot load and compressed write verification");
  console.log(JSON.stringify({status:"saved",verified:true,recordReads:db.reads,peakHeapMiB:Math.ceil(peakHeap/1048576),maxRssMiB:Math.ceil(process.resourceUsage().maxRSS/1024)}));
  db.sql.close();
} else {
  test("v71 long-history draft saves under a 96 MiB V8 heap cap", {timeout:120000}, async () => {
    const { build } = await import("esbuild");
    const dir = await mkdtemp(join(tmpdir(), "worldbook-memory-"));
    try {
      await build({stdin:{contents:'export {cloneDefaultLibrary, ensureWorldBranches} from "./lib/worldbook"; export {worldReadVersion} from "./lib/read-snapshot";',resolveDir:new URL("..",import.meta.url).pathname},bundle:true,platform:"node",format:"esm",outfile:join(dir,"fixture-api.mjs")});
      const {cloneDefaultLibrary,ensureWorldBranches,worldReadVersion} = await import(pathToFileURL(join(dir,"fixture-api.mjs")));
      const library=cloneDefaultLibrary(); library.sessions=[]; library.worlds=[library.worlds[0]];
      const world=ensureWorldBranches(library.worlds[0],[]); library.worlds[0]=world;
      const template=world.entries.find(entry=>entry.type!=="规则");
      for(let i=0;i<250;i++) world.entries.push({...template,id:`history-${i}`,type:"其他",title:`历史档案${i}`,tags:[],triggers:[],pinned:false,mode:"manual",content:"历史资料内容需要完整保留。".repeat(110),updatedAt:"2026-11-03"});
      const branch=world.branches[0], point=branch.checkpoints.at(-1);
      branch.checkpoints=Array.from({length:40},(_,i)=>({...point,id:`cp-${i}`,parentId:i?`cp-${i-1}`:null,entries:world.entries,sessionIds:[]}));
      branch.headId="cp-39";
      const raw_text="艾拉拉抵达庭院。";
      const request={world_id:world.id,mutation_id:"v71-memory-draft",expected_checkpoint_id:branch.headId,expected_branch_id:world.activeBranchId,expected_read_version:await worldReadVersion(library,world.id),save_trigger:"user_request",raw_text,current_scene:raw_text,session_title:"抵达庭院",changes:[]};
      const json=JSON.stringify(world);
      const payload="gz1:"+gzipSync(json).toString("base64");
      await writeFile(join(dir,"fixture.json"),JSON.stringify({payload,request}));
      const result=await new Promise((resolve,reject)=>{
        const child=spawn(process.execPath,["--max-old-space-size=96",new URL(import.meta.url).pathname,"--child",dir],{stdio:["ignore","pipe","pipe"]});
        let stdout="",stderr="";child.stdout.on("data",data=>stdout+=data);child.stderr.on("data",data=>stderr+=data);child.on("error",reject);child.on("exit",(code,signal)=>resolve({code,signal,stdout,stderr}));
      });
      assert.equal(result.code,0,`child ${result.signal}: ${result.stderr.slice(-4000)} ${result.stdout}`);
      const stats=JSON.parse(result.stdout.trim().split("\n").at(-1));
      assert.equal(stats.verified,true);
      console.log(JSON.stringify({fixtureJsonMiB:Math.round(Buffer.byteLength(json)/1048576),checkpoints:40,entries:world.entries.length,...stats}));
    } finally { await rm(dir,{recursive:true,force:true}); }
  });
}
