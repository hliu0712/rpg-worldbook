import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {sqliteD1} from "./helpers/sqlite-d1.mjs";
const bundle=await build({stdin:{contents:'export * from "./db/worldbook-store"; export * from "./db/storage-status"; export {stageDraft,finishDraft,readDraft} from "./db/save-drafts"; export {copyEntries,cloneDefaultLibrary,ensureWorldBranches,rewindStoryBranch} from "./lib/worldbook";export {worldReadVersion} from "./lib/read-snapshot";',resolveDir:new URL("..",import.meta.url).pathname},bundle:true,platform:"node",format:"esm",write:false});
const api=await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);
function fixture(){
 const library=api.cloneDefaultLibrary();library.sessions=[];
 const world=api.ensureWorldBranches(library.worlds[0],[]);library.worlds[0]=world;
 const branch=world.branches[0],point=branch.checkpoints[0];
 branch.checkpoints=Array.from({length:40},(_,i)=>({...point,id:`point-${i}`,parentId:i?`point-${i-1}`:null,entries:world.entries.map(entry=>({...entry,content:entry.content+` 历史版本${i}`})),sessionIds:["s1","s2","s3"],currentScene:`场景${i}`}));branch.headId="point-39";
 world.entries=branch.checkpoints.at(-1).entries;
 library.worlds.push({...structuredClone(world),id:"world-other",name:"另一世界"});
 library.sessions=[1,2,3].map(i=>({id:`s${i}`,worldId:world.id,title:`202${i}赛季 Rowan`,summary:`事件${i}：Rowan 的比赛`,rawText:`原文${i}🐉`.repeat(30),createdAt:`2026-01-0${i}`}));
 return library;
}
test("v72 scoped writes preserve other worlds, historical snapshots, provenance and complete backups",async()=>{
 const db=await sqliteD1(),original=fixture();await api.putStoredLibrary(db,original,0);
 const cold=db.sql.prepare("SELECT payload FROM worldbook_parts WHERE kind='world' AND item_id='world-other'").get().payload;
 const scope=await api.getStoredLibrary(db,undefined,original.worlds[0].id,false);
 assert.equal(scope.library.worlds.length,1);
 const branch=scope.library.worlds[0].branches[0];
 assert.equal(branch.checkpoints.filter(point=>point.entries.length).length,1,"only current HEAD hydrated");
 assert.equal(branch.checkpoints.at(-1).entries[0].content,original.worlds[0].entries[0].content);
 assert.equal(await api.worldReadVersion(scope.library,original.worlds[0].id),await api.worldReadVersion(original,original.worlds[0].id));
 const next={...scope.library,worlds:[{...scope.library.worlds[0],name:"新名字"}]};
 await api.putStoredLibrary(db,next,scope.revision,undefined,undefined,scope);
 assert.equal(db.sql.prepare("SELECT payload FROM worldbook_parts WHERE kind='world' AND item_id='world-other'").get().payload,cold);
 const full=await api.getStoredLibrary(db);
 assert.equal(full.library.worlds.length,2);assert.deepEqual(full.library.worlds[0].branches,JSON.parse(JSON.stringify(original.worlds[0].branches)));
 assert.deepEqual(full.library.sessions,original.sessions);
 assert.equal(api.rewindStoryBranch(full.library.worlds[0]).entries[0].content,original.worlds[0].branches[0].checkpoints[38].entries[0].content);
 assert.equal(await api.putStoredLibrary(db,next,scope.revision,undefined,undefined,scope),null);
 const status=await api.storageStatus(db);assert.ok(status.stored_bytes>0);assert.equal(status.history_separated,true);assert.equal(status.quota_bytes,null);
 db.sql.close();
});
test("v72 history pages preserve Unicode raw text, query metadata, branch visibility and revision guards",async()=>{
 const db=await sqliteD1(),original=fixture(),world_id=original.worlds[0].id;
 await api.putStoredLibrary(db,original,0);
 const first=await api.historyPage(db,{world_id,query:"Rowan",limit:2});
 assert.equal(first.items.length,2);assert.equal(first.next_offset,2);
 const second=await api.historyPage(db,{world_id,query:"Rowan",offset:2,limit:2,expected_revision:first.source_revision});assert.equal(second.items.length,1);
 let text="",offset=0; do {const page=await api.historyPage(db,{world_id,session_id:"s1",offset,limit:11,expected_revision:first.source_revision});text+=page.text;offset=page.next_offset;}while(offset!==null);
 assert.equal(text,original.sessions[0].rawText);
 assert.equal((await api.historyPage(db,{world_id:"world-other",session_id:"s1"})).status,"not_found");
 const current=await api.getStoredLibrary(db);current.library.worlds[0].premise+=" 更新";
 await api.putStoredLibrary(db,current.library,current.revision,undefined,undefined,current);
 assert.equal((await api.historyPage(db,{world_id,offset:2,expected_revision:first.source_revision})).status,"snapshot_changed");
 db.sql.close();
});
test("v72 interrupted split migration is atomic and legacy reads remain available",async()=>{
 const db=await sqliteD1(),original=fixture();db.sql.prepare("INSERT INTO worldbook_libraries VALUES ('site-owner',?,7,'2026-01-01')").run(JSON.stringify(original));
 const old=await api.getStoredLibrary(db,undefined,original.worlds[0].id,false);assert.equal(old.revision,7);
 const batch=db.batch.bind(db);db.batch=async statements=>{if(statements[0].query.startsWith("INSERT OR IGNORE INTO worldbook_heads"))throw new Error("interrupted");return batch(statements);};
 await assert.rejects(api.putStoredLibrary(db,old.library,7,undefined,undefined,old),/interrupted/);
 assert.equal(db.sql.prepare("SELECT COUNT(*) n FROM worldbook_parts").get().n,0);
 assert.deepEqual((await api.getStoredLibrary(db)).library,old.library);
 db.batch=batch;await api.putStoredLibrary(db,old.library,7,undefined,undefined,old);
 assert.equal((await api.getStoredLibrary(db)).revision,8);db.sql.close();
});

test("v72 MCP archive and capacity tools are read-only and return usable page continuations",async()=>{
 const db=await sqliteD1(),original=fixture(),world_id=original.worlds[0].id;
 await api.putStoredLibrary(db,original,0);
 const worker=(await import(new URL("../dist/server/index.js",import.meta.url))).default;
 const call=async(name,args)=>{
   const response=await worker.fetch(new Request("http://localhost/mcp",{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream","mcp-protocol-version":"2025-11-25"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),{DB:db},{waitUntil(){},passThroughOnException(){}});
   const envelope=await response.json();assert.equal(envelope.error,undefined);assert.equal(envelope.result.isError,undefined);return envelope.result.structuredContent;
 };
 const first=await call("read_story_history",{world_id,query:"Rowan",limit:1});assert.equal(first.items.length,1);assert.equal(first.next_call.tool,"read_story_history");
 const second=await call(first.next_call.tool,first.next_call.arguments);assert.notEqual(second.items[0].id,first.items[0].id);
 const raw=await call("read_story_history",{world_id,session_id:first.items[0].id,limit:10,expected_revision:first.source_revision});assert.equal(raw.text.length,10);assert.equal(raw.next_call.arguments.offset,10);
 const status=await call("inspect_storage_status",{});assert.ok(status.stored_bytes>0);assert.equal(status.pending_drafts,0);
 assert.equal(db.sql.prepare("SELECT revision FROM worldbook_heads").get().revision,1);db.sql.close();
});

test("v72 long raw-history uses metadata for old sessions and preserves deferred originals on save",async()=>{
 const db=await sqliteD1(),original=fixture(),world_id=original.worlds[0].id;
 original.sessions=Array.from({length:18},(_,i)=>({...original.sessions[0],id:`raw-${i}`,rawText:`第${i}份不可丢失原文🐉`.repeat(500),createdAt:`2026-01-${String(i+1).padStart(2,"0")}`}));
 for(const point of original.worlds[0].branches[0].checkpoints)point.sessionIds=original.sessions.map(session=>session.id);
 await api.putStoredLibrary(db,original,0);
 const current=await api.getStoredLibrary(db,undefined,world_id,false);
 assert.equal(current.library.sessions.filter(session=>session.rawTextDeferred).length,12);
 assert.equal(await api.worldReadVersion(current.library,world_id),await api.worldReadVersion(original,world_id));
 const deferred=current.library.sessions.find(session=>session.rawTextDeferred);
 const saved=await api.putStoredLibrary(db,{...current.library,worlds:[{...current.library.worlds[0],premise:"更大的存档"}]},current.revision,undefined,undefined,current);
 assert.equal(saved.revision,2);
 const full=await api.getStoredLibrary(db);assert.deepEqual(full.library.sessions,original.sessions);
 const page=await api.historyPage(db,{world_id,session_id:deferred.id,limit:16000});assert.equal(page.text,original.sessions.find(session=>session.id===deferred.id).rawText);
 db.sql.close();
});

test("v72 verifies existing rv2 drafts against original raw content without replacing their snapshot",async()=>{
 const db=await sqliteD1(),library=fixture(),world_id=library.worlds[0].id;
 // Independent old implementation of the hash, from the previous release.
 const legacyBundle=await build({entryPoints:[new URL("./helpers/legacy-read-snapshot.ts",import.meta.url).pathname],bundle:true,platform:"node",format:"esm",write:false});
 const old=await import(`data:text/javascript;base64,${Buffer.from(legacyBundle.outputFiles[0].text).toString("base64")}`);
 const oldVersion=await old.worldReadVersion(library,world_id);
 assert.equal(await api.worldReadVersion(library,world_id,undefined,true),oldVersion);
 await api.putStoredLibrary(db,library,0);
 const current=await api.getStoredLibrary(db,undefined,world_id,false,true);
 assert.equal(await api.worldReadVersion(current.library,world_id,undefined,true),oldVersion);
 db.sql.close();
});

test("v75 source search continues across empty pages, preserves literal offsets and excludes rewound sources",async()=>{
 const db=await sqliteD1(),library=fixture(),world=library.worlds[0],world_id=world.id;
 const sessions=Array.from({length:12},(_,i)=>({...library.sessions[0],id:"src-"+i,title:"纪事",summary:"日常",rawText:i===0||i===11?"🐉账本上写着 [7]+。":"其他记载"}));
 library.sessions=sessions;
 const branch=world.branches[0];
 branch.checkpoints.at(-1).sessionIds=sessions.slice(0,11).map(s=>s.id);
 await api.putStoredLibrary(db,library,0);
 const first=await api.historyPage(db,{world_id,query:"[7]+"});
 assert.equal(first.search_scope,"source");assert.equal(first.scanned_count,8);
 assert.deepEqual(first.items,[]);assert.equal(first.next_offset,8);assert.equal(first.scan_complete,false);
 const last=await api.historyPage(db,{world_id,query:"[7]+",offset:8,expected_revision:first.source_revision});
 assert.deepEqual(last.items.map(item=>item.id),["src-0"]);assert.equal(last.scan_complete,true);
 const hit=last.items[0];assert.equal(hit.read_call.arguments.expected_revision,first.source_revision);assert.equal(sessions[0].rawText.slice(hit.match_offset,hit.match_offset+4),"[7]+");
 assert.equal((await api.historyPage(db,{world_id,session_id:hit.id,offset:hit.excerpt_start,limit:hit.summary.length})).text,hit.summary);
 assert.equal((await api.historyPage(db,{world_id,query:"[7]+",offset:8,expected_revision:0})).status,"snapshot_changed");
 assert.equal((await api.historyPage(db,{world_id,query:"纪事",search_in:"source"})).search_scope,"source");
 db.sql.close();
});

test("a scoped write cannot replace a session belonging to another world", async () => {
  const db = await sqliteD1();
  try {
    const original = fixture();
    await api.putStoredLibrary(db, original, 0);
    const other = await api.getStoredLibrary(db, undefined, "world-other", false);
    const collision = { ...original.sessions[0], worldId: "world-other", rawText: "另一份原文" };
    await assert.rejects(api.putStoredLibrary(db, { ...other.library, sessions: [collision] },
      other.revision, undefined, undefined, other), /编号已用于其他世界/);
    const full = await api.getStoredLibrary(db);
    assert.equal(full.revision, other.revision);
    assert.deepEqual(full.library.sessions, original.sessions);
  } finally { db.sql.close(); }
});

test("a colliding draft in another world cannot be returned or cleared", async () => {
  const db = await sqliteD1();
  try {
    const original = await api.stageDraft(db, "first", "shared-number", { raw_text: "原文" }, [], "digest-a");
    const collision = await api.stageDraft(db, "second", "shared-number", {}, [], "digest-b");
    assert.deepEqual(collision, { draft_saved: false, draft_error: "id_conflict" });
    await api.finishDraft(db, "second", "shared-number", true);
    const kept = await api.readDraft(db, original.draft_id);
    assert.equal(kept.status, "pending");
    assert.equal(JSON.parse(kept.payload).raw_text, "原文");
  } finally { db.sql.close(); }
});

test("branch tools on a >50 MiB archive read only the index, world and requested snapshot", async () => {
  const db = await sqliteD1();
  try {
    const library = fixture(), world = library.worlds[0], world_id = world.id;
    const main = world.branches[0];
    main.checkpoints[38].sessionId = "session-target-write";
    await api.putStoredLibrary(db, library, 0);

    // Valid old-style uncompressed records: each one is small, but a full
    // table read would exceed D1's limit even for this one world alone.
    const remove = db.sql.prepare("DELETE FROM worldbook_parts WHERE kind='checkpoint' AND item_id=?");
    const insert = db.sql.prepare("INSERT INTO worldbook_parts VALUES ('site-owner', 'checkpoint', ?, ?, ?)");
    for (const point of main.checkpoints) {
      const ref = world_id + "/" + point.id;
      const payload = JSON.stringify({...point, id:ref}) + " ".repeat(point.id === "point-2" ? 2_700_000 : 1_400_000);
      remove.run(ref);
      for (let start = 0; start < payload.length; start += 300_000)
        insert.run(ref, start / 300_000, payload.slice(start, start + 300_000));
    }
    assert.ok(db.sql.prepare("SELECT sum(length(payload)) AS n FROM worldbook_parts").get().n > 50 * 1024 ** 2);
    const records = () => db.sql.prepare("SELECT kind,item_id,part_index,payload FROM worldbook_parts WHERE item_id='world-other' OR kind IN ('session','directory') ORDER BY kind,item_id,part_index").all();
    const untouched = records();
    const reads = [];
    const batch = db.batch.bind(db);
    db.batch = async statements => {
      for (const s of statements.filter(s => /^SELECT .* FROM worldbook_parts/i.test(s.query))) {
        assert.match(s.query, /kind = \? AND item_id = \? AND part_index >= \?.* LIMIT \?/);
        reads.push(s.values.slice(1, 4));
      }
      return batch(statements);
    };
    const worker = (await import(new URL("../dist/server/index.js", import.meta.url))).default;
    const call = async (name, args = {}) => {
      const response = await worker.fetch(new Request("http://localhost/mcp", {
        method:"POST", headers:{"content-type":"application/json",accept:"application/json, text/event-stream"},
        body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:{world_id,...args}}}),
      }), {DB:db}, {waitUntil(){},passThroughOnException(){}});
      const {result} = await response.json();
      assert.ok(!result.isError, JSON.stringify(result.content));
      return result.structuredContent;
    };
    assert.equal((await call("list_branches")).branches[0].head_id, "point-39");
    assert.deepEqual(reads.splice(0), [["branch_index", world_id, 0]]);
    db.sql.prepare("DELETE FROM worldbook_parts WHERE kind='branch_index' AND item_id=?").run(world_id);
    assert.equal((await call("list_branches")).branches[0].checkpoints.length, 40);
    assert.deepEqual(reads.splice(0).map(row => row[0]), ["branch_index", "world"]);

    assert.equal((await call("rewind_branch")).checkpoint_id, "point-38");
    assert.deepEqual([...new Set(reads.splice(0).filter(row => row[0] === "checkpoint").map(row => row[1]))], [world_id + "/point-38"]);
    await call("undo_story_update", {mutation_id:"target-write",expected_checkpoint_id:"point-38"});
    assert.equal((await call("list_branches")).branches.find(b => b.id === main.id).head_id, "point-37");
    const {branch_id} = await call("create_branch", {name:"旧站重开",checkpoint_id:"point-2"});
    assert.ok(reads.splice(0).some(row => row[1] === world_id + "/point-2" && row[2] === 8));
    const fork = (await call("list_branches")).branches.find(b => b.id === branch_id);
    assert.ok(fork);
    const entries = async () => {
      const encoded = db.sql.prepare("SELECT payload FROM worldbook_parts WHERE kind='world' AND item_id=? ORDER BY part_index").all(world_id).map(row=>row.payload).join("");
      const {gunzipSync} = await import("node:zlib");
      return JSON.parse(gunzipSync(Buffer.from(encoded.slice(4), "base64"))).entries;
    };
    assert.deepEqual(await entries(), JSON.parse(JSON.stringify(api.copyEntries(main.checkpoints[2].entries))));
    await call("switch_branch", {branch_id:main.id});
    assert.deepEqual(await entries(), JSON.parse(JSON.stringify(api.copyEntries(main.checkpoints[37].entries))));
    assert.deepEqual(records(), untouched);
    assert.equal(db.sql.prepare("SELECT revision FROM worldbook_heads").get().revision, 5);
  } finally { db.sql.close(); }
});

test("a concurrent save cannot turn one rewind into a rewind of a different HEAD", async () => {
  const db = await sqliteD1();
  try {
    const library = fixture(), world = library.worlds[0];
    await api.putStoredLibrary(db, library, 0);
    const batch = db.batch.bind(db);
    db.batch = async statements => {
      if (statements[0].query.startsWith("UPDATE worldbook_heads")) {
        db.sql.prepare("UPDATE worldbook_heads SET revision=revision+1").run();
        db.batch = batch;
      }
      return batch(statements);
    };
    await assert.rejects(api.changeWorldBranch(db, world.id,
      w => w.branches[0].checkpoints.at(-1).parentId, api.rewindStoryBranch), /重新查看/);
    const index = await api.listWorldBranches(db, world.id);
    assert.equal(index.branches[0].head_id, "point-39");
    assert.equal(db.sql.prepare("SELECT revision FROM worldbook_heads").get().revision, 2);
  } finally { db.sql.close(); }
});

test("name-based resume selects a world without reading the archive, including old saves", async () => {
  const db = await sqliteD1();
  try {
    const library = fixture(), world = library.worlds[0];
    world.name = "RE：Counter-Strike｜职业选手生涯";
    await api.putStoredLibrary(db, library, 0);
    // Cold archive data alone exceeds the D1 result limit.
    db.sql.exec(`WITH RECURSIVE parts(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM parts WHERE i<179)
      INSERT INTO worldbook_parts SELECT 'site-owner','checkpoint','cold',i,zeroblob(300000) FROM parts`);
    const batch = db.batch.bind(db), reads = [];
    db.batch = async statements => {
      for (const s of statements.filter(s => /^SELECT .* FROM worldbook_parts/i.test(s.query))) {
        assert.match(s.query, / AND (kind |item_id )/, "no account-wide archive reads");
        reads.push(s.values.slice(1));
      }
      return batch(statements);
    };
    const before = await api.resolveResumeLibrary(db, "", world.id);
    for (const missing of [null, "resume_index", "directory"]) {
      if (missing) db.sql.prepare("DELETE FROM worldbook_parts WHERE kind=?").run(missing);
      reads.length = 0;
      const ambiguous = await api.resolveResumeLibrary(db, "");
      assert.equal(ambiguous.resolution.status, "needs_choice");
      assert.ok(reads.every(([kind]) => kind === "resume_index" || (missing && kind === "world")));
      const result = await api.resolveResumeLibrary(db, world.name);
      assert.deepEqual(result.resolution, before.resolution);
      assert.deepEqual((await api.resolveResumeLibrary(db, "继续 CS 生涯")).resolution, before.resolution);
      assert.deepEqual(result.library.worlds, before.library.worlds);
      assert.deepEqual(result.library.sessions, before.library.sessions);
    }
    assert.equal(db.sql.prepare("SELECT revision FROM worldbook_heads").get().revision, 1);
  } finally { db.sql.close(); }
});

test("MCP searches and fetches only the chosen world, across empty pages on a >50 MiB archive", async () => {
  const db = await sqliteD1();
  try {
    const library = fixture(), world = library.worlds[0], world_id = world.id;
    library.sessions = Array.from({length:12}, (_,i) => ({
      ...library.sessions[0], id:"sample-"+i, rawText:i === 0 ? "稀有旧章标记" : "日常",
    }));
    world.branches[0].checkpoints.at(-1).sessionIds = library.sessions.map(s => s.id);
    library.sessions.push({...library.sessions[0],worldId:"world-other",id:"foreign-session"});
    await api.putStoredLibrary(db, library, 0);
    db.sql.exec(`WITH RECURSIVE parts(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM parts WHERE i<179)
      INSERT INTO worldbook_parts SELECT 'site-owner','checkpoint','cold',i,zeroblob(300000) FROM parts`);
    const worker = (await import(new URL("../dist/server/index.js", import.meta.url))).default;
    const call = async (name,args) => {
      const response = await worker.fetch(new Request("http://localhost/mcp", {
        method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream"},
        body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}}),
      }), {DB:db}, {waitUntil(){},passThroughOnException(){}});
      const result = (await response.json()).result;
      assert.ok(!result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    const query = "稀有旧章标记";
    db.reads = 0;
    assert.equal((await call("search",{query})).status,"world_required");
    assert.equal((await call("fetch_many",{requests:[{id:"world:"+world_id},{id:"world:world-other"}]})).status,"world_required");
    assert.equal(db.reads,0,"the two unscoped calls perform no payload reads");
    const batch = db.batch.bind(db);
    db.batch = async statements => {
      for (const s of statements.filter(s => /^SELECT .* FROM worldbook_parts/i.test(s.query))) {
        assert.match(s.query,/AND (kind |item_id )/);
        assert.ok(!s.values.some(v => String(v).includes("world-other") || String(v).includes("foreign-session")));
      }
      return batch(statements);
    };
    for (const old of [false,true]) {
      if (old) db.sql.prepare("DELETE FROM worldbook_parts WHERE kind='directory' AND item_id=?").run(world_id);
      const first = await call("search",{query,world_id});
      assert.deepEqual(await call("search",{query:"world:"+world_id+" "+query}),first);
      assert.equal(first.results.length,0);
      assert.equal(first.next_call.arguments.world_id,world_id);
      const last = await call("search",first.next_call.arguments);
      assert.equal(last.scan_complete,true);
      assert.equal(last.results.length,1);
      const {id} = last.results[0];
      assert.equal(id,"session:"+world_id+":sample-0");
      assert.match((await call("fetch",{id})).text,/稀有旧章标记/);
      assert.match((await call("fetch_many",{requests:[{id}]})).results[0].item.text,/稀有旧章标记/);
      assert.equal((await call("search",{...first.next_call.arguments,expected_revision:0})).status,"snapshot_changed");
    }
  } finally { db.sql.close(); }
});

test("creating a world appends atomically without reading another world's 50 MiB archive", async () => {
  const db = await sqliteD1();
  try {
    await api.putStoredLibrary(db, fixture(), 0);
    db.sql.exec(`WITH RECURSIVE parts(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM parts WHERE n<55)
      INSERT INTO worldbook_parts SELECT 'site-owner','checkpoint','cold/history',n,zeroblob(1000000) FROM parts`);
    const readHead = () => db.sql.prepare("SELECT * FROM worldbook_heads").get();
    const before = readHead();
    const prepare = db.prepare.bind(db);
    db.prepare = query => {
      assert.doesNotMatch(query, /^SELECT .*FROM worldbook_(?:parts|libraries)/i);
      return prepare(query);
    };
    db.sql.exec("CREATE TRIGGER reject_directory BEFORE INSERT ON worldbook_parts WHEN NEW.kind='directory' BEGIN SELECT RAISE(ABORT,'test rollback'); END");
    await assert.rejects(api.createStoredWorld(db,"测试","生涯","一句话"), /test rollback/);
    assert.deepEqual(readHead(), before);
    db.sql.exec("DROP TRIGGER reject_directory");
    const created = await api.createStoredWorld(db,"测试","生涯","一句话");
    const after = readHead();
    assert.equal(created.revision, before.revision + 1);
    assert.equal(after.active_world_id, created.world.id);
    assert.deepEqual(JSON.parse(after.world_ids), [...JSON.parse(before.world_ids), created.world.id]);
    assert.equal(after.session_ids, before.session_ids);
    assert.equal(after.deleted_world_ids, before.deleted_world_ids);
    db.prepare = prepare;
    const resumed = await api.resolveResumeLibrary(db, "", created.world.id);
    assert.equal(resumed.library.worlds[0].premise, "一句话");
  } finally { db.sql.close(); }
});

test("R2 cold migration verifies bytes, keeps every branch head hot and restores historical checkpoints", async () => {
  const db=await sqliteD1(), library=fixture(), world=library.worlds[0];
  const worker=(await import(new URL("../dist/server/index.js",import.meta.url))).default;
  const data=new Map(), jobs=[];
  let corrupt=true;
  const bucket={async put(k,v){data.set(k,v)},async get(k){return data.has(k)?{text:async()=>corrupt?"bad":data.get(k)}:null}};
  const call=async(name,args)=>{
    const response=await worker.fetch(new Request("http://localhost/mcp",{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),{DB:db,BUCKET:bucket},{waitUntil(job){jobs.push(job)}});
    return (await response.json()).result;
  };
  try {
    await api.putStoredLibrary(db,library,0);
    const inspect=()=>db.sql.prepare("SELECT item_id,payload FROM worldbook_parts WHERE kind='checkpoint' AND part_index=0 ORDER BY item_id").all();
    const initial=inspect();
    const failure=await call("archive_checkpoint_batch",{});
    assert.equal(failure.isError,true);assert.deepEqual(inspect(),initial);
    corrupt=false;
    let next="",moved=0;
    do {
      const {structuredContent:r}=await call("archive_checkpoint_batch",{after:next,limit:8});
      moved+=r.moved;next=r.next;
    } while(next);
    assert.equal(moved,78);
    assert.deepEqual(inspect().filter(r=>!r.payload.startsWith("r2:")).map(r=>r.item_id),initial.filter(r=>r.item_id.endsWith("/point-39")).map(r=>r.item_id));
    const opts={world_id:world.id};
    assert.equal((await call("resume_world",opts)).isError,undefined);
    const rewind=await call("rewind_branch",opts);
    assert.equal(rewind.isError,undefined,JSON.stringify(rewind.content));
    await Promise.all(jobs);
    assert.ok(!inspect().find(r=>r.item_id===world.id+"/point-38").payload.startsWith("r2:"));
    const branch=await call("create_branch",{...opts,name:"历史恢复验收",checkpoint_id:"point-2"});
    assert.equal(branch.isError,undefined,JSON.stringify(branch.content));
    const pack=(await call("resume_world",opts)).structuredContent;
    assert.ok(pack.text.includes("场景2"));
    await Promise.all(jobs);
  } finally {db.sql.close();}
});
