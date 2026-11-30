import assert from "node:assert/strict";
import test from "node:test";
import {build} from "esbuild";
import {sqliteD1} from "./helpers/sqlite-d1.mjs";
const bundled=await build({stdin:{contents:'export {assembleGenerationPrompt} from "./lib/generation-prompt";export {prepareAutomaticContext} from "./lib/automatic-context";export {cloneDefaultLibrary,ensureWorldBranches} from "./lib/worldbook";export {getStoredLibrary,putStoredLibrary} from "./db/worldbook-store";',resolveDir:new URL("..",import.meta.url).pathname},bundle:true,platform:"node",format:"esm",write:false});
const api=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
function fixture(){
 const library=api.cloneDefaultLibrary();library.sessions=[];
 const world=api.ensureWorldBranches(library.worlds[0],[]);library.worlds=[world];world.protagonistId="entry-elara";
 const rule=world.entries.find(entry=>entry.type==="规则");rule.content="专属规则标记甲：不得替玩家接受邀请；仅在赛后写 reactions；每次至多 6 段，例外是用户要求完整统计。";rule.visibility="gm_only";
 const head=world.branches[0].checkpoints[0];head.entries=world.entries;head.continuation={phase:"冬日邀约",pending_choice:"尚未决定是否赴约",next_beat:"计划去北城",discussed_only:["只讨论过庆典"]};
 return {library,world,rule};
}
async function call(db,name,args){
 const worker=(await import(new URL("../dist/server/index.js",import.meta.url))).default;
 const response=await worker.fetch(new Request("http://localhost/mcp",{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream","mcp-protocol-version":"2025-11-25"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),{DB:db},{waitUntil(){},passThroughOnException(){}});
 const envelope=await response.json();assert.equal(envelope.error,undefined);assert.equal(envelope.result.isError,undefined,JSON.stringify(envelope.result));return envelope.result;
}
test("v73 default turn and resume return one assembled GM prompt and retain unchanged source snapshots",async()=>{
 const db=await sqliteD1(),{library,world,rule}=fixture();await api.putStoredLibrary(db,library,0);
 const before=await api.getStoredLibrary(db);
 for(const name of ["prepare_turn","resume_world"]){
  const result=await call(db,name,{world_id:world.id,player_action:"继续邀请对话"}),pack=result.structuredContent;
  assert.equal(pack.generation_prompt.format,"assembled_v1");assert.equal(pack.generation_prompt.text_location,"structuredContent.text");assert.equal(pack.rule_prompt.text,undefined);
  assert.equal(pack.text.split(rule.content).length-1,1,"rule body occurs once");assert.equal(JSON.stringify(result.content).includes(rule.content),false);
  assert.equal(pack.text.slice(pack.rule_prompt.text_range.start_char,pack.rule_prompt.text_range.end_char).includes(rule.content),true);
  assert.match(pack.text,/尚未决定是否赴约/);assert.match(pack.text,/计划去北城/);assert.match(pack.text,/只讨论过庆典/);assert.match(pack.text,/next_beat 仅为计划/);
  assert.equal(pack.generation_prompt.visibility,"gm_only");assert.equal(pack.session_bootstrap.required_prompt,"text");assert.equal(pack.generation_prompt.source_checkpoint_id,pack.head_checkpoint_id);
  assert.ok(pack.generation_prompt.estimated_tokens>0);assert.equal(pack.player_text,undefined);
 }
 const after=await api.getStoredLibrary(db);assert.equal(after.revision,before.revision);assert.deepEqual(after.library,before.library);db.sql.close();
});
test("v73 legacy transport and explicit player preview preserve their distinct contracts",async()=>{
 const db=await sqliteD1(),{library,world,rule}=fixture();await api.putStoredLibrary(db,library,0);
 const legacy=(await call(db,"prepare_turn",{world_id:world.id,prompt_format:"legacy"})).structuredContent;
 assert.match(legacy.rule_prompt.text,/专属规则标记甲/);assert.equal(legacy.text.includes(rule.content),false);assert.equal(legacy.generation_prompt,undefined);
 const preview=(await call(db,"prepare_turn",{world_id:world.id,include_player_preview:true})).structuredContent;
 assert.equal(preview.player_text.includes(rule.content),false);assert.equal(preview.text.includes(rule.content),true);db.sql.close();
});
test("v73 oversized rules stay incomplete and use guarded page continuation without truncation claims",async()=>{
 const db=await sqliteD1(),{library,world,rule}=fixture();rule.content="规则开头。"+"需要完整保留适用条件、否定和例外。".repeat(6000)+"规则末尾仅在用户同意后签约。";await api.putStoredLibrary(db,library,0);
 const pack=(await call(db,"prepare_turn",{world_id:world.id})).structuredContent;
 assert.equal(pack.generation_prompt.ready_for_generation,false);assert.equal(pack.generation_prompt.status,"needs_rules");assert.equal(pack.rule_prompt.complete,false);
 const next=pack.rule_prompt.next_call;assert.equal(next.tool,"read_world_rules");assert.equal(next.arguments.expected_read_version,pack.source_read_version);
 let full=pack.text.slice(pack.rule_prompt.text_range.start_char,pack.rule_prompt.text_range.end_char),current=next;
 while(current){const page=await call(db,current.tool,current.arguments);full+=page.content[0].text;current=page.structuredContent.next_call;}
 assert.ok(full.includes(rule.content));assert.match(full,/规则末尾仅在用户同意后签约/);db.sql.close();
});
test("v73 readiness respects final draft restoration, warnings and incomplete dependency gates",()=>{
 const {library,world}=fixture(),base=api.prepareAutomaticContext(library,world.id,"继续",16000,"https://example.test","snapshot-test");
 for(const status of ["needs_draft_read","needs_autosave","needs_context","blocked"]){
  const pack=api.assembleGenerationPrompt({...base,read_workflow:{status,next_calls:[{tool:"prepare_autosave",arguments:{world_id:world.id}}]},automatic_read:{ready_for_play:false}});
  assert.equal(pack.generation_prompt.ready_for_generation,false);assert.equal(pack.generation_prompt.status,status);assert.match(pack.text,/不开始新的剧情/);
 }
 const ready=api.assembleGenerationPrompt({...base,consistency_warnings:[],read_workflow:{status:"ready",next_calls:[]},automatic_read:{ready_for_play:true}});
 assert.equal(ready.generation_prompt.ready_for_generation,true);
 const blocked=api.assembleGenerationPrompt({...base,rule_prompt:{...base.rule_prompt,status:"blocked",complete:false},read_workflow:{status:"ready",next_calls:[]}});
 assert.equal(blocked.generation_prompt.status,"blocked");
});
test("v73 assembly is deterministic, retains complete rules and never mutates the input",()=>{
 const {library,world}=fixture(),pack=api.prepareAutomaticContext(library,world.id,"继续",16000,"https://example.test","snapshot-test");
 const before=JSON.stringify(pack),first=api.assembleGenerationPrompt(pack),second=api.assembleGenerationPrompt(pack);
 assert.deepEqual(first,second);assert.equal(JSON.stringify(pack),before);assert.ok(first.text.includes(pack.rule_prompt.text));
 assert.equal(first.generation_prompt.source_read_version,"snapshot-test");assert.ok(first.generation_prompt.estimated_tokens>=pack.estimated_tokens);
});

test("v73 actual buffered events and fresh-window source recovery gate the assembled prompt",async()=>{
 for(const boundary of [undefined,{kind:"state_changed",outcome:"邀请已送出",event_status:"ongoing"}]){
  const db=await sqliteD1(),{library,world}=fixture();await api.putStoredLibrary(db,library,0);
  const initial=(await call(db,"prepare_turn",{world_id:world.id})).structuredContent;
  const staged=(await call(db,"stage_story_turn",{...initial.save_workflow.expected_arguments,turn_id:"prompt-v73-buffer-001",raw_text:"艾拉拉送出邀请，邀请已送出，玩家尚未作答。",...(boundary?{boundary}:{})})).structuredContent;
  assert.equal(staged.source_saved,true);
  const resumed=(await call(db,"resume_world",{world_id:world.id})).structuredContent;
  assert.equal(resumed.generation_prompt.ready_for_generation,false);
  assert.equal(resumed.generation_prompt.status,boundary?"needs_autosave":"needs_draft_read");
  assert.equal(resumed.generation_prompt.next_calls.some(call=>call.tool==="prepare_autosave"),true);
  assert.equal(resumed.text.includes("邀请已送出，玩家尚未作答。"),false,"unread buffer cannot enter authoritative text");
  assert.equal(db.sql.prepare("SELECT revision FROM worldbook_heads").get().revision,1);db.sql.close();
 }
});

test("v73 web-local prompt requires a fresh cloud read and never claims current cloud authority",()=>{
 const {library,world}=fixture(),base=api.prepareAutomaticContext(library,world.id,"继续",16000,"https://example.test");
 const pack=api.assembleGenerationPrompt({...base,consistency_warnings:[],read_workflow:{status:"ready",next_calls:[]},automatic_read:{ready_for_play:true}});
 assert.equal(pack.generation_prompt.ready_for_generation,false);assert.equal(pack.generation_prompt.status,"needs_cloud_read");
 assert.deepEqual(pack.generation_prompt.next_calls,[{tool:"resume_world",arguments:{world_id:world.id}}]);assert.match(pack.text,/本地预览未核对云端读取版本/);
});

test("v74 resolves competing rule, recovery and blocked instructions in order",()=>{
 const {library,world}=fixture();
 const base=api.prepareAutomaticContext(library,world.id,"继续",16000,"https://example.test","snapshot");
 const page={tool:"read_world_rules",arguments:{world_id:world.id}};
 const restore={tool:"prepare_autosave",arguments:{world_id:world.id,buffer_id:"buffer-1"}};
 const input={...base,consistency_warnings:[],rule_prompt:{...base.rule_prompt,complete:false,next_call:page}};
 for(const [workflow,status,calls] of [
   [{status:"needs_draft_read",next_calls:[restore]},"needs_draft_read",[restore]],
   [{status:"blocked",next_calls:[restore]},"blocked",[]],
   [{status:"needs_context",next_calls:[restore,page]},"needs_rules",[page]]
 ]){
   const result=api.assembleGenerationPrompt({...input,read_workflow:workflow}).generation_prompt;
   assert.equal(result.status,status);assert.deepEqual(result.next_calls,calls);
   assert.equal(result.next_step,calls.length?"call_tool":"review");
 }
});

test("smart handoff flags later same-line scenes and missed receipts without writing history", async () => {
  const db = await sqliteD1(), {library, world} = fixture();
  try {
    const head = world.branches[0].checkpoints[0], world_id = world.id;
    head.currentScene = "当前2019-06-21法国Northport，小组赛结束。";
    await api.putStoredLibrary(db, library, 0);
    const read = async (name, continuity) => (await call(db, name, {world_id, continuity})).structuredContent;
    const ready = (await read("resume_world")).generation_prompt;
    assert.equal(ready.next_step, "generate");
    assert.equal(ready.after_story_generation.tool, "stage_story_turn");
    assert.equal((await read("prepare_turn", {previous_turn_unstaged:true})).generation_prompt.next_step, "review");
    assert.equal((await read("prepare_turn", {played_date:"2019-06-22"})).generation_prompt.next_step, "generate");
    assert.equal((await read("prepare_turn", {played_date:"2020-12-16"})).status, "possible_save_gap");
    const insert = db.sql.prepare("INSERT INTO worldbook_save_drafts VALUES (?,?,?,?,?,?,?,?,?,?,?)");
    const draft = (id, branch, base, scene) => insert.run(id,"site-owner",world_id,id,JSON.stringify({
      expected_branch_id:branch,expected_checkpoint_id:base,current_scene:scene}),"digest","[]",1,"pending","2026-11-22","2026-11-22");
    draft("other","another",head.id,"2020-12-16 远征。");
    draft("abandoned",world.activeBranchId,"abandoned-checkpoint","2020-12-16 远征。");
    draft("future",world.activeBranchId,head.id,"讨论2020-12-16的安排。");
    assert.equal((await read("resume_world")).generation_prompt.next_step, "generate");
    draft("later",world.activeBranchId,head.id,"2020年12月16日，远征。");
    for (const name of ["resume_world","prepare_turn"]) {
      const pack = await read(name);
      assert.equal(pack.pending_autosave.pending_count, 0);
      assert.equal(pack.autosave_continuity.draft_id, "later");
      assert.equal(pack.generation_prompt.next_step, "review");
      assert.match(pack.text,/2019-06-21/); assert.match(pack.text,/2020-12-16/);
      assert.equal((await read(name,{use_saved_scene:true})).generation_prompt.next_step,"generate");
    }
    assert.equal((await api.getStoredLibrary(db)).revision, 1);
    await call(db,"set_world_save_policy",{world_id,mode:"manual"});
    assert.equal((await read("resume_world",{previous_turn_unstaged:true})).autosave_continuity,undefined);
  } finally { db.sql.close(); }
});

test("shared charter reaches a new world and a pre-charter save through their normal entry points", async () => {
  const db = await sqliteD1(), {library, world} = fixture();
  try {
    await api.putStoredLibrary(db, library, 0);
    const created = (await call(db, "create_world", {name:"宪章验收"})).structuredContent;
    for (const request of [created.next_call, {tool:"resume_world", arguments:{world_id:world.id}}]) {
      const pack = (await call(db, request.tool, request.arguments)).structuredContent;
      const range = pack.rule_prompt.text_range;
      const rules = pack.text.slice(range.start_char, range.end_char);
      assert.equal(pack.rule_prompt.charter_version, "1");
      assert.equal(pack.text.split("RPG 工具须知").length, 2);
      assert.deepEqual([...rules.matchAll(/^(\d\d)｜/gm)].map(m => m[1]), Array.from({length:4}, (_,i)=>String(i+1).padStart(2,"0")));
      assert.equal(rules.includes("专属规则标记甲"), request.arguments.world_id === world.id);
    }
  } finally { db.sql.close(); }
});
