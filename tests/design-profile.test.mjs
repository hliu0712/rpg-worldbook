import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {sqliteD1} from "./helpers/sqlite-d1.mjs";
const b=await build({stdin:{contents:'export {cloneDefaultLibrary,ensureWorldBranches,activeCheckpoint,rewindStoryBranch} from "./lib/worldbook";export {getStoredLibrary,putStoredLibrary} from "./db/worldbook-store";export {worldReadVersion} from "./lib/read-snapshot";export {resolveAuthoritativeHead} from "./lib/state-resolver";export {compileRuntimeContext} from "./lib/runtime-compiler";export {createStoryBranch, switchStoryBranch,updateWorkingCheckpoint} from "./lib/worldbook";export {proposeEvidenceRepairs} from "./lib/draft-repair";export {checkWorldHealth} from "./lib/memory-integrity";',resolveDir:new URL("..",import.meta.url).pathname},bundle:true,platform:"node",format:"esm",write:false});
const api=await import(`data:text/javascript;base64,${Buffer.from(b.outputFiles[0].text).toString("base64")}`);
async function setup(){
 const db=await sqliteD1(),library=api.cloneDefaultLibrary();library.sessions=[];library.worlds=[api.ensureWorldBranches(library.worlds[0],[])];
 library.worlds[0].premise="尚未创建主角";
 await api.putStoredLibrary(db,library,0);
 const worker=(await import(new URL("../dist/server/index.js",import.meta.url))).default;
 const call=async(name,args)=>{
  const response=await worker.fetch(new Request("http://localhost/mcp",{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream","mcp-protocol-version":"2025-11-25"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),{DB:db},{waitUntil(){},passThroughOnException(){}});
  const envelope=await response.json();assert.equal(envelope.error,undefined);assert.equal(envelope.result.isError,undefined,JSON.stringify(envelope.result));
  return envelope.result.structuredContent??JSON.parse(envelope.result.content[0].text);
 };
 const world_id=library.worlds[0].id;
 const pack=await call("prepare_turn",{world_id});
 const raw_text="Rowan的父亲是一名建筑师。家庭资产具体数额未定。";
 const args={...pack.save_workflow.expected_arguments,mutation_id:"design-v76-initial",raw_text,title:"Rowan",type:"角色",protagonist:true,fields:[{field:"父亲职业",value:"建筑师",status:"confirmed",evidence:"Rowan的父亲是一名建筑师。"},{field:"家庭资产",status:"pending",value:"",evidence:"家庭资产具体数额未定。"}]};
 return {db,call,args,world_id,library};
}
test("v76 mixed initial fields save with provenance, pending GM context, preserved HEAD and idempotent retry",async()=>{
 const {db,call,args,world_id,library}=await setup(),old=api.activeCheckpoint(library.worlds[0]);
 const saved=await call("save_world_design",args);assert.equal(saved.status,"saved");assert.equal(saved.verified,true);assert.equal(saved.pending_count,1);
 const stored=await api.getStoredLibrary(db),world=stored.library.worlds[0],head=api.activeCheckpoint(world);
 assert.equal(world.protagonistId,saved.entry_id);assert.equal(head.currentScene,old.currentScene);assert.deepEqual(head.continuation,old.continuation);assert.deepEqual(head.clock,old.clock);assert.deepEqual(world.stateEvents,library.worlds[0].stateEvents);
 const profile=world.entries.find(entry=>entry.id===saved.entry_id);assert.equal(profile.designFields.length,2);assert.equal(profile.content.includes("家庭资产"),false);assert.match(profile.content,/建筑师/);
 const repeated=await call("save_world_design",args);assert.equal(repeated.status,"already_saved");assert.equal(repeated.verified,true);assert.equal((await api.getStoredLibrary(db)).revision,stored.revision);
 const pack=await call("prepare_turn",{world_id,include_player_preview:true});assert.match(pack.text,/待定设计/);assert.match(pack.text,/家庭资产/);assert.equal(pack.player_text.includes("家庭资产"),false);
 const pending=await call("inspect_world_design",{world_id});assert.equal(pending.items.length,1);assert.equal(pending.items[0].status,"pending");
 const health=await call("inspect_world_health",{world_id});assert.ok(health.issues.some(issue=>issue.code==="stale_world_overview"));
 assert.equal(stored.library.sessions[0].recordKind,"design");
 const next={...args,...pack.save_workflow.expected_arguments,target_id:saved.entry_id,protagonist:false,mutation_id:"design-v76-final",raw_text:"Rowan的家庭资产确认金额为100万。",fields:[{field:"家庭资产",status:"confirmed",value:"100万",evidence:"Rowan的家庭资产确认金额为100万。"}]};
 assert.equal((await call("save_world_design",next)).status,"saved");assert.equal((await call("inspect_world_design",{world_id})).items.length,0);db.sql.close();
});
test("v76 evidence errors and stale snapshots preserve the entire original library",async()=>{
 const {db,call,args}=await setup(),before=await api.getStoredLibrary(db);
 for(const fields of [[{...args.fields[0],value:"117"}],[{...args.fields[1],status:"confirmed",value:"未定"}]]){
  const result=await call("save_world_design",{...args,fields});assert.equal(result.status,"needs_review");assert.equal(result.written,false);
  assert.equal((await api.getStoredLibrary(db)).revision,before.revision);
 }
 assert.equal((await call("save_world_design",args)).status,"saved");
 assert.equal((await call("save_world_design",{...args,mutation_id:"design-v76-stale"})).status,"snapshot_changed");
 assert.equal((await call("save_world_design",{...args,title:"Other"})).status,"id_conflict");db.sql.close();
});
test("v76 source-only repair proposes literal evidence without changing facts or numeric states",()=>{
 const payload={raw_text:"Rowan是建筑师。Rowan年龄为17岁。",changes:[{facts:["Rowan是建筑师。"],evidence:"概括性来源",state_changes:[{subject:"Rowan",field:"年龄",to:"17",evidence:"另一个概括"}]}]};
 const patches=api.proposeEvidenceRepairs(payload);assert.deepEqual(patches,[{path:"changes[0].evidence",value:"Rowan是建筑师。"}]);assert.equal(payload.changes[0].evidence,"概括性来源");
 assert.deepEqual(api.proposeEvidenceRepairs({...payload,changes:[{facts:["Rowan从事建筑行业"],evidence:"没有出处"}]}),[]);
});
test("v76 draft repair roundtrip retains raw text and validates the original mutation",async()=>{
 const {db,call,args,world_id}=await setup();
 const payload={...args,session_title:"确认抵达",current_scene:"抵达庭院。",raw_text:"抵达庭院。",changes:[{action:"new",type:"事件",title:"抵达庭院",facts:["抵达庭院。"],evidence:"错误概括",confidence:"high",certainty:"confirmed"}]};
 const raw=JSON.stringify(payload);
 db.sql.prepare("INSERT INTO worldbook_save_drafts VALUES (?,?,?,?,?,?,?,?,?,?,?)").run("test-design-repair","site-owner",world_id,"design-v76-initial",raw,"x",JSON.stringify({issues:[{code:"EVIDENCE_SOURCE_MISMATCH",path:"changes[0].evidence"}]}),1,"pending","2026-11-09","2026-11-09");
 const repair=await call("repair_story_draft",{draft_id:"test-design-repair",expected_version:1});assert.equal(repair.status,"repair_proposed");assert.equal(db.sql.prepare("SELECT payload FROM worldbook_save_drafts").get().payload,raw);
 const patched=await call(repair.next_call.tool,repair.next_call.arguments);assert.equal(patched.draft_version,2);
 const saved=await call(patched.next_call.tool,patched.next_call.arguments);assert.equal(saved.status,"saved");assert.equal(saved.verified,true);db.sql.close();
});

test("v76 confirmed profile corrections and branch replay require review",async()=>{
 const {db,call,args,world_id}=await setup();const first=await call("save_world_design",args);
 const pack=await call("prepare_turn",{world_id});
 const updated={...args,...pack.save_workflow.expected_arguments,target_id:first.entry_id,mutation_id:"design-v76-correction",fields:[{field:"父亲职业",value:"工程师",status:"confirmed",evidence:"Rowan的父亲是工程师。"}],raw_text:"Rowan的父亲是工程师。"};
 const result=await call("save_world_design",updated);assert.equal(result.status,"needs_review");assert.ok(result.issues.some(issue=>issue.code==="DESIGN_CORRECTION_REVIEW"));
 const current=await api.getStoredLibrary(db);const rolled=api.rewindStoryBranch(current.library.worlds[0]);await api.putStoredLibrary(db,{...current.library,worlds:[rolled]},current.revision,undefined,undefined,current);
 assert.equal((await call("save_world_design",args)).status,"recorded_elsewhere");db.sql.close();
});

test("v77 overlapping profile submissions reconcile against the winner", async () => {
  for (const identical of [true, false]) {
    const { db, call, args } = await setup();
    try {
      const batch = db.batch.bind(db);
      let winner;
      db.batch = async statements => {
        if (statements[0].query.startsWith("UPDATE worldbook_heads")) {
          db.batch = batch;
          winner = await call("save_world_design", identical ? args : { ...args, mutation_id: "other-profile-request" });
        }
        return batch(statements);
      };
      const later = await call("save_world_design", args);
      assert.equal(winner.status, "saved");
      assert.equal(later.status, identical ? "already_saved" : "snapshot_changed");
      assert.equal(later.next_call.tool, "resume_world");
      assert.equal((await api.getStoredLibrary(db)).library.sessions.length, 1);
    } finally { db.sql.close(); }
  }
});

test("v77 target identity and compact pending reminders survive a fresh client", async () => {
  const { db, call, args, world_id } = await setup();
  try {
    const value = "待议".repeat(220);
    const field = { field: "家庭资产", status: "pending", value, evidence: value };
    const saved = await call("save_world_design", { ...args, raw_text: "Rowan：" + value, fields: [field] });
    assert.equal(saved.status, "saved");
    const pack = await call("prepare_turn", { world_id });
    assert.match(pack.text, /家庭资产/);
    assert.ok(!pack.text.includes(value));
    assert.equal((await call("inspect_world_design", { world_id })).items[0].value, value);
    const followup = { ...args, ...pack.save_workflow.expected_arguments, target_id: `entry:${world_id}:${saved.entry_id}`, mutation_id: "profile-reference-update" };
    const wrong = await call("save_world_design", { ...followup, title: "Mira" });
    assert.ok(wrong.issues.some(issue => issue.code === "DESIGN_TARGET_NAME_MISMATCH"));
    assert.equal((await call("save_world_design", followup)).status, "saved");
  } finally { db.sql.close(); }
});

test("v77 two worlds using the same design submission number retain separate histories", async () => {
  const { db, call, args, library } = await setup();
  try {
    const before = await api.getStoredLibrary(db);
    const other = { ...structuredClone(library.worlds[0]), id: "world-second-profile", name: "第二个世界" };
    await api.putStoredLibrary(db, { ...before.library, worlds: [...before.library.worlds, other] }, before.revision);
    const first = await call("save_world_design", args);
    assert.equal(first.status, "saved");
    const pack = await call("prepare_turn", { world_id: other.id });
    const blocked = await call("save_world_design", { ...args, ...pack.save_workflow.expected_arguments });
    assert.equal(blocked.status, "id_conflict");
    const full = await api.getStoredLibrary(db);
    assert.equal(full.revision, first.revision);
    assert.deepEqual(full.library.sessions.map(record => [record.worldId, record.rawText]), [[args.world_id, args.raw_text]]);
  } finally { db.sql.close(); }
});

test("branch switching and rewind restore the protagonist from the chosen checkpoint", async () => {
  const { db, call, args, world_id, library } = await setup();
  try {
    const first = library.worlds[0].entries.find(entry => entry.type === "角色");
    await call("set_world_protagonist", { world_id, entity_ref: first.id });
    const main = (await call("list_branches", { world_id })).active_branch_id;
    const fork = await call("create_branch", { world_id, name: "支线" });
    const pack = await call("prepare_turn", { world_id });
    const second = await call("save_world_design", { ...args, ...pack.save_workflow.expected_arguments, protagonist: false });
    await call("set_world_protagonist", { world_id, entity_ref: second.entry_id });
    const before = await api.getStoredLibrary(db);
    await call("set_world_protagonist", { world_id, entity_ref: second.entry_id });
    assert.equal((await api.getStoredLibrary(db)).revision, before.revision);
    await call("switch_branch", { world_id, branch_id: main });
    assert.equal((await call("prepare_turn", { world_id })).authoritative_head.protagonist_id, first.id);
    await call("switch_branch", { world_id, branch_id: fork.branch_id });
    assert.equal((await call("prepare_turn", { world_id })).authoritative_head.protagonist_id, second.entry_id);
    await call("rewind_branch", { world_id });
    assert.equal((await call("prepare_turn", { world_id })).authoritative_head.protagonist_id, first.id);
  } finally { db.sql.close(); }
});

test("old checkpoints use the original selection only where that character exists", () => {
  const library = api.cloneDefaultLibrary();
  let world = api.ensureWorldBranches(library.worlds[0]);
  const person = world.entries.find(entry => entry.type === "角色");
  const old = api.activeCheckpoint(world);
  delete old.protagonistId;
  world.protagonistId = person.id;
  const main = world.activeBranchId;
  const fork = api.createStoryBranch(world, "旧存档分支", old.id);
  const other = { ...person, id: "new-character", title: "另一位角色" };
  const changed = api.updateWorkingCheckpoint({ ...fork, entries: [...fork.entries, other], protagonistId: other.id });
  assert.equal(api.switchStoryBranch(changed, main).protagonistId, person.id);
  old.entries = old.entries.filter(entry => entry.id !== person.id);
  assert.equal(api.createStoryBranch(world, "没有该人物", old.id).protagonistId, undefined);
});

test("protagonist states prefer entity IDs and only use unambiguous legacy names", () => {
  const library = api.cloneDefaultLibrary();
  const actor = library.worlds[0].entries.find(entry => entry.type === "角色");
  actor.aliases = ["同名", "唯一旧名"];
  const other = { ...actor, id: "another-actor", title: "同名", aliases: [] };
  const world = { ...library.worlds[0], entries: [actor, other], protagonistId: actor.id,
    stateEvents: [[actor.id, "旧称"], [other.id, actor.title], [undefined, "同名"], [undefined, "唯一旧名"]]
      .map(([subjectId,subject], i) => ({id: String(i), subjectId, subject, field: "积分", to: String(i)})) };
  delete world.branches;
  library.worlds = [world];
  assert.deepEqual(api.resolveAuthoritativeHead(library, world.id).protagonistStates.map(s => s.id), ["0","3"]);
  delete world.protagonistId;
  actor.tags = ["主角"]; other.tags = ["主角"];
  const pack = api.compileRuntimeContext(library, world.id, "继续");
  assert.equal(pack.authoritative_head.protagonist_id, null);
  assert.match(pack.text, /主角未指定/);
});
