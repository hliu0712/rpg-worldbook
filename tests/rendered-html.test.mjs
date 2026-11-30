import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { randomBytes } from "node:crypto";

const APP_VERSION = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version;
const APP_RELEASE = `v${APP_VERSION.split(".")[1]}`;

test("v64 rules are a complete independent generation prompt with scopes and GM boundaries", async () => {
  const bundled = await build({ stdin: { contents: 'export {compileRuntimeContext} from "./lib/runtime-compiler"; export {cloneDefaultLibrary} from "./lib/worldbook";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const { compileRuntimeContext, cloneDefaultLibrary } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library = cloneDefaultLibrary(), world = library.worlds[0];
  world.protagonistId = "entry-elara";
  const rule = world.entries.find((entry) => entry.type === "规则");
  rule.content = "语言与叙事规则。".repeat(2000) + "末尾要求：比赛结束必须有完整reactions。";
  rule.mode = "manual"; rule.tier = "low"; rule.appliesTo = ["尚未到达的档案室"];
  rule.readConditions = { all: [{ kind: "scene", value: "尚未到达的档案室" }] };
  world.entries.push({ ...rule, id: "gm-rule-v64", title: "秘密机制", visibility: "gm_only", content: "幕后龙印暗号不得向玩家泄露。", readConditions: undefined, secretFacts: [{ id: "sf", text: "仅守门人知道隐秘机关。", certainty: "claim", knownBy: ["守门人"] }] });
  const before = JSON.stringify(library);
  const pack = compileRuntimeContext(library, world.id, "继续", 6000, "test-read-version");
  assert.equal(pack.rule_prompt.complete, true);
  assert.match(pack.rule_prompt.text, /末尾要求：比赛结束必须有完整reactions/);
  assert.match(pack.rule_prompt.text, /尚未到达的档案室/);
  assert.match(pack.rule_prompt.text, /生效条件/);
  assert.match(pack.rule_prompt.text, /幕后龙印暗号/);
  assert.match(pack.rule_prompt.text, /claim.*守门人/);
  assert.doesNotMatch(pack.rule_prompt.text, /中段省略|正文已截短/);
  assert.doesNotMatch(pack.text, /语言与叙事规则|幕后龙印暗号|末尾要求/);
  assert.doesNotMatch(pack.player_text, /幕后龙印暗号|隐秘机关|语言与叙事规则/);
  assert.ok(pack.estimated_tokens <= 6000, "rules do not consume the narrative retrieval budget");
  assert.ok(pack.required_ids.includes(`entry:${world.id}:${rule.id}`));
  assert.equal(JSON.stringify(library), before, "compiling prompts never writes or migrates rules");
});

test("v64 dedicated rule writes preserve story state, validate targets and evidence, and retry idempotently", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const pack = (await call("prepare_turn", { world_id })).structuredContent;
  const raw_text = "记录地点变化；晚钟响后更新港口巡夜名单。";
  const args = { ...pack.save_workflow.expected_arguments, mutation_id: "rules-v64-independent-001", raw_text, title: "巡夜记录", rules: [{ action: "new", title: "回复巡夜记录协议", facts: [raw_text], evidence: raw_text, confidence: "high" }] };
  const before = JSON.stringify(env.DB.row);
  const forged = await call("save_world_rules", { ...args, rules: [{ ...args.rules[0], facts: ["用户从未要求的规则。"] }] });
  assert.equal(forged.structuredContent.status, "needs_review");
  assert.equal(JSON.stringify(env.DB.row), before);
  const wrongTarget = await call("save_world_rules", { ...args, rules: [{ ...args.rules[0], action: "update", target_id: "entry-elara" }] });
  assert.equal(wrongTarget.structuredContent.status, "invalid_rule_target");
  assert.equal(JSON.stringify(env.DB.row), before);
  const injected = await call("save_world_rules", { ...args, rules: [{ ...args.rules[0], state_changes: [{ subject: "艾拉拉", field: "位置", to: "王宫" }] }] });
  assert.equal(injected.isError, true);
  assert.equal(JSON.stringify(env.DB.row), before);
  const saved = await call("save_world_rules", args);
  assert.equal(saved.structuredContent.status, "saved", JSON.stringify(saved));
  assert.equal(saved.structuredContent.verified, true);
  assert.equal(saved.structuredContent.record_kind, "rules");
  const stored = await readRowLibrary(env), world = stored.worlds.find((item) => item.id === world_id);
  const head = world.branches.find((item) => item.id === world.activeBranchId).checkpoints.at(-1);
  assert.equal(head.currentScene, pack.current_scene);
  assert.deepEqual(head.openThreads, pack.open_threads);
  assert.deepEqual(world.stateEvents, []);
  assert.equal(stored.sessions.find((item) => item.id === `session-${args.mutation_id}`).recordKind, "rules");
  const revision = env.DB.head.revision;
  assert.equal((await call("save_world_rules", args)).structuredContent.status, "already_saved");
  assert.equal(env.DB.head.revision, revision);
  const resumed = (await call("resume_world", { world_id })).structuredContent;
  assert.match(resumed.rule_prompt.text, /记录地点变化/);
  assert.doesNotMatch(resumed.text, /\[规则更新\] 巡夜记录/);
  assert.equal(resumed.save_workflow.policy.mode, pack.save_workflow.policy.mode);
  const readBefore = JSON.stringify(env.DB);
  const read = await call("read_world_rules", { world_id });
  assert.equal(read.structuredContent.complete, true);
  assert.match(read.content[0].text, /记录地点变化/);
  assert.equal(JSON.stringify(env.DB), readBefore);
  const stale = await call("save_world_rules", { ...args, mutation_id: "rules-v64-stale-002" });
  assert.equal(stale.structuredContent.status, "snapshot_changed");
  assert.equal(env.DB.head.revision, revision);
});

test("v64 oversized rules require same-snapshot continuation before generation", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-large-rules-v64";
  const body = "完整规则开始。" + "每次叙事保留玩家自主选择权。".repeat(9000) + "完整规则结束。";
  const library = { version: 1, activeWorldId: world_id, sessions: [], worlds: [{ id: world_id, name: "长规则测试", genre: "测试", premise: "测试", entries: [{ id: "rule-long", type: "规则", title: "完整规则", subtitle: "", content: body, tags: [], triggers: [], priority: 100, mode: "always", pinned: true, createdAt: "2026-10-29", updatedAt: "2026-10-29" }] }] };
  env.DB.row = { owner_id: "site-owner", revision: 1, updated_at: "2026-10-29", library_json: JSON.stringify(library) };
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const before = JSON.stringify(env.DB.row);
  const pack = (await call("prepare_turn", { world_id })).structuredContent;
  assert.equal(pack.rule_prompt.complete, false);
  assert.equal(pack.automatic_read.ready_for_play, false);
  assert.equal(pack.rule_prompt.next_call.tool, "read_world_rules");
  const first = pack.rule_prompt;
  let full = first.text, next = first.next_call;
  while (next) {
    const page = await call(next.tool, next.arguments);
    assert.equal(page.structuredContent.start_char, full.length);
    assert.equal(page.structuredContent.source_read_version, first.source_read_version);
    full += page.content[0].text;
    next = page.structuredContent.next_call;
  }
  assert.equal(full.length, first.total_chars);
  assert.ok(full.includes(body));
  assert.equal(JSON.stringify(env.DB.row), before);
  const unguarded = await call("read_world_rules", { world_id, offset_chars: 80000 });
  assert.equal(unguarded.structuredContent.status, "requires_refresh");
  library.worlds[0].entries[0].content += "新规则。";
  env.DB.row.library_json = JSON.stringify(library);
  const changed = await call(first.next_call.tool, first.next_call.arguments);
  assert.equal(changed.structuredContent.status, "snapshot_changed");
  assert.equal(changed.structuredContent.text, undefined);
});

const autosaveMigration = await readFile(new URL("../drizzle/0005_messy_sharon_carter.sql",import.meta.url),"utf8");
const draftMigration = await readFile(new URL("../drizzle/0004_dazzling_shinobi_shaw.sql",import.meta.url),"utf8");

const brandCompatBundle = await build({stdin:{contents:'export {LEGACY_NAMESPACE} from "./lib/legacy-brand";',resolveDir:new URL("..",import.meta.url).pathname},bundle:true,platform:"node",format:"esm",write:false});
const {LEGACY_NAMESPACE} = await import(`data:text/javascript;base64,${Buffer.from(brandCompatBundle.outputFiles[0].text).toString("base64")}`);

// Existing feature fixtures exercise the explicitly supported legacy response.
// Default assembled transport is covered independently in generation-prompt.test.
function legacyTurnParams(method, params) {
  return method==="tools/call" && ["resume_world","prepare_turn"].includes(params?.name)
    ? {...params,arguments:{prompt_format:"legacy",...params.arguments}} : params;
}
async function localMcp(worker, env, method, params, overrides = {}) {
  params=legacyTurnParams(method,params);
  return worker.fetch(new Request("http://localhost/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25", ...overrides },
    body: JSON.stringify({ jsonrpc: "2.0", id: 58, method, params }),
  }), env, ctx);
}

test("local MCP discovers tools and performs verified saves", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const call = async (method, params, headers) => {
    const response = await localMcp(worker, env, method, params, headers);
    assert.equal(response.status, 200, await response.clone().text());
    const payload = await response.json();
    assert.equal(payload.error, undefined, JSON.stringify(payload));
    return payload.result;
  };
  const list = await call("tools/list", {});
  assert.ok(list.tools.some((tool) => tool.name === "save_story_update"));
  assert.ok(list.tools.some((tool) => tool.name === "review_story_update"));
  assert.equal(list.tools.find((tool) => tool.name === "prepare_story_update").annotations.readOnlyHint, true);
  assert.ok(list.tools.find((tool) => tool.name === "save_story_update").inputSchema.properties.expected_read_version);
  const noVersion = await call("tools/list", {}, { "mcp-protocol-version": "2025-03-26" });
  assert.equal(noVersion.tools.length, list.tools.length);
  const pack = (await call("tools/call", { name: "prepare_turn", arguments: { world_id: "world-mistport" } })).structuredContent;
  const text = "雾港巡逻队在北门找到红色旗帜。";
  const args = { world_id: "world-mistport", mutation_id: "native-v58-save-001", expected_checkpoint_id: pack.head_checkpoint_id,
    expected_branch_id: pack.branch_id, expected_read_version: pack.source_read_version, raw_text: text, session_title: "北门巡逻",
    changes: [{ action: "new", type: "事件", title: "北门旗帜发现", facts: [text], evidence: text, certainty: "confirmed", confidence: "high" }] };
  const saved = await call("tools/call", { name: "save_story_update", arguments: args });
  assert.equal(saved.structuredContent.status, "saved", JSON.stringify(saved));
  assert.equal(saved.structuredContent.verified, true);
  assert.equal(saved.isError, undefined);
  assert.ok((await readRowLibrary(env)).sessions.some((session) => session.id === "session-native-v58-save-001"));
  assert.equal((await call("tools/call", { name: "save_story_update", arguments: args })).structuredContent.status, "already_saved");
  const badTool = await call("tools/call", { name: "nonexistent", arguments: {} });
  assert.equal(badTool.isError, true);
});

test("MCP accepts local clients and rejects public hosts and cross-origin browser writes", async () => {
  const worker = await loadWorker(), env = makeEnv(), before = JSON.stringify(env.DB.row);
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_world", arguments: { name: "Forbidden" } } });
  for (const [url, extraHeaders] of [
    ["https://worldbook.example/mcp", {}],
    ["http://worldbook.example/api/mcp", {}],
    ["http://localhost/mcp", { origin: "https://unrelated.example" }],
    ["http://localhost/mcp", { origin: "null" }],
    ["http://localhost/mcp", { "sec-fetch-site": "cross-site" }],
  ]) {
    const result = await worker.fetch(new Request(url, { method: "POST", body, headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream", ...extraHeaders,
    } }), env, ctx);
    assert.equal(result.status, 403);
    assert.equal(result.headers.get("access-control-allow-origin"), null);
  }
  const unknown = await localMcp(worker, env, "tools/list", {}, { "mcp-protocol-version": "2099-01-01" });
  assert.equal(unknown.status, 400);
  assert.equal(JSON.stringify(env.DB.row), before);
});

test("v58 rejected saves expose actionable failure and repair without inventing evidence or writing partially", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const pack = (await call("prepare_turn", { world_id })).structuredContent;
  assert.match(pack.save_workflow.instruction, /备份文件不能冒充/);
  const text = "河岸出现一块刻有圆圈的石碑。";
  const args = { world_id, mutation_id: "v58-repaired-same-id", expected_checkpoint_id: pack.head_checkpoint_id,
    expected_branch_id: pack.branch_id, expected_read_version: pack.source_read_version, raw_text: text, session_title: "河岸石碑",
    changes: [{ action: "new", type: "物品", title: "河岸石碑", facts: ["河边有人发现神秘石头。"], evidence: text, certainty: "confirmed", confidence: "high" }] };
  const before = JSON.stringify(env.DB.row);
  for (const tool of ["prepare_story_update", "save_story_update"]) {
    const rejected = await call(tool, args), result = rejected.structuredContent;
    assert.equal(rejected.isError, true);
    assert.equal(result.status, "needs_review"); assert.equal(result.written, false);
    assert.equal(result.mutation_id, args.mutation_id);
    assert.ok(result.recovery.repairs.some((repair) => repair.repairable && /真实对话原文/.test(repair.action)));
    assert.match(rejected.content[0].text, /原文摘录/);
    assert.match(rejected.content[0].text, /Markdown.*备份/);
    assert.match(rejected.content[0].text, /不能改写 raw_text/);
    assert.match(result.recovery.retry_policy, /没有服务器重试次数锁/);
    assert.match(result.recovery.retry_policy, /只读 prepare_story_update/);
    assert.equal(JSON.stringify(env.DB.row), before);
  }
  const conflict = structuredClone(args);
  conflict.changes[0] = { ...conflict.changes[0], facts: [text], action: "conflict", conflict_kind: "correction" };
  const blocked = (await call("save_story_update", conflict)).structuredContent;
  assert.ok(blocked.recovery.repairs.some((repair) => !repair.repairable));
  assert.equal(JSON.stringify(env.DB.row), before);
  args.changes[0].facts = [text];
  const preparation = (await call("prepare_story_update", args)).structuredContent;
  assert.equal(preparation.status, "ready_to_save");
  assert.equal(JSON.stringify(env.DB.row), before, "repairing readonly preparation still does not write");
  const saved = (await call(preparation.next_call.tool, preparation.next_call.arguments)).structuredContent;
  assert.equal(saved.status, "saved"); assert.equal(saved.verified, true);
  assert.equal((await readRowLibrary(env)).sessions.filter((session) => session.id === `session-${args.mutation_id}`).length, 1);
});
import { decodeStoredJson, encodeStoredJson } from "../lib/storage-codec.ts";

test("compresses repeated checkpoint snapshots and keeps turn packs within budget", async () => {
  const repeated = JSON.stringify({ snapshots: Array.from({ length: 40 }, () => "同一份大型世界记忆".repeat(20_000)) });
  const encoded = await encodeStoredJson(repeated);
  assert.match(encoded, /^gz1:/);
  assert.ok(encoded.length < repeated.length / 20);
  assert.equal(await decodeStoredJson(encoded), repeated);

  const env = makeEnv();
  env.DB.row = {
    owner_id: "site-owner",
    revision: 7,
    updated_at: new Date().toISOString(),
    library_json: JSON.stringify({
      version: 1,
      activeWorldId: "world-large",
      sessions: [],
      worlds: [{
        id: "world-large", name: "大型世界", genre: "测试", premise: "测试上下文硬限制",
        entries: [{ id: "entry-sealed", type: "规则", title: "后台封存包", subtitle: "", content: "A".repeat(80_000), tags: [], triggers: [], priority: 100, mode: "always", pinned: true, tier: "high", memoryKind: "fixed", certainty: "confirmed", createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
      }],
    }),
  };
  const worker = await loadWorker();
  const result = await mcpCall(worker, env, "tools/call", { name: "prepare_turn", arguments: { include_player_preview: true, world_id: "world-large", player_action: "继续" } });
  assert.ok(result.structuredContent.estimated_tokens <= result.structuredContent.budget_tokens);
  assert.deepEqual(result.structuredContent.sealed_reference_ids, ["entry:world-large:entry-sealed"]);
  assert.doesNotMatch(result.structuredContent.text, /A{512}/);
  assert.equal(result.structuredContent.rule_prompt.complete, false);
  assert.match(result.structuredContent.rule_prompt.text, /编码材料不可作为可读规则/);
});

test("review tags link event cards, wider writes and paged reads preserve context boundaries", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const world_id = "world-mistport";
  const raw_text = `旁白：灰潮商会在旧海关签署新航路协议。${"潮水起落。".repeat(40000)}`;
  const draft = await call("review_story_update", {
    world_id, source_name: "长剧情", raw_text, session_title: "航路协议", session_summary: "签署协议", current_scene: "旧海关", open_threads: ["调查新航路"],
    changes: [{ action: "new", type: "事件", title: "新航路协议签署", subtitle: "潮汐会议", facts: ["灰潮商会在旧海关签署新航路协议"], evidence: "灰潮商会在旧海关签署新航路协议", confidence: "high", certainty: "confirmed", target_title: "" }],
  });
  assert.equal(draft.isError, undefined, JSON.stringify(draft));
  assert.ok(draft.structuredContent.review.changes[0].tags.includes("势力:灰潮商会"));
  assert.ok(draft.structuredContent.review.changes[0].related_entity_ids.includes("entry-greytide"));
  const commit = await call("commit_story_update", draft.structuredContent.commit_payload);
  assert.equal(commit.isError, undefined, JSON.stringify(commit));
  const world = (await readRowLibrary(env)).worlds[0];
  const event = world.entries.find((entry) => entry.title === "新航路协议签署");
  assert.ok(event.relatedEntityIds.includes("entry-greytide"));
  const pack = (await call("prepare_turn", { include_player_preview: true, world_id, player_action: "询问灰潮商会的动向" })).structuredContent;
  assert.equal(pack.budget_tokens, 16000);
  assert.match(pack.text, /新航路协议签署/);
  assert.match(pack.player_text, /新航路协议签署/);
  const tuned = await call("prepare_turn", { include_player_preview: true, world_id, player_action: "询问灰潮商会的动向", budget_tokens: 24000 });
  assert.equal(tuned.structuredContent.budget_tokens, 24000);
  assert.ok(tuned.content[0].text.length < 400);
  const first = JSON.parse((await call("fetch", { id: `session:${world_id}:session-${draft.structuredContent.review.mutation_id}`, max_chars: 80000 })).content[0].text);
  assert.equal(first.metadata.start_char, 0);
  assert.equal(first.metadata.next_offset, 80000);
  const second = JSON.parse((await call("fetch", { id: first.id, max_chars: 80000, offset_chars: first.metadata.next_offset })).content[0].text);
  assert.equal(second.metadata.start_char, 80000);
  assert.equal(second.metadata.next_offset, 160000);
  const third = JSON.parse((await call("fetch", { id: first.id, max_chars: 80000, offset_chars: second.metadata.next_offset })).content[0].text);
  assert.equal(third.metadata.next_offset, null);
  assert.ok(third.text.length > 30000);
});

test("legacy review fields are ignored and same-batch tags resolve in either order", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const raw_text = "青石盟宣布春潮计划，由青石盟主持。";
  const draft = await call("review_story_update", {
    world_id: "world-mistport", raw_text, session_title: "新势力出现",
    changes: [
      { action: "new", type: "事件", title: "春潮计划", facts: [raw_text], evidence: raw_text, certainty: "confirmed", confidence: "high", review_level: "attention", attention_reasons: ["旧卡"], classification_audit: { requested: "high", applied: "low", changed: true, reason: "不可成为数据" }, evidence_match: { quality: "missing", score: 0 } },
      { action: "new", type: "势力", title: "青石盟", facts: ["青石盟主持春潮计划"], evidence: raw_text, certainty: "confirmed", confidence: "high" },
    ],
  });
  assert.equal(draft.isError, undefined, JSON.stringify(draft));
  assert.ok(draft.structuredContent.review.changes[0].tags.includes("势力:青石盟"));
  assert.equal("review_level" in draft.structuredContent.commit_payload.changes[0], false);
  const payload = draft.structuredContent.commit_payload;
  payload.changes = draft.structuredContent.review.changes;
  payload.changes[0].classification_overridden = true;
  const result = await call("commit_story_update", payload);
  assert.equal(result.isError, undefined, JSON.stringify(result));
  const world = (await readRowLibrary(env)).worlds[0];
  const event = world.entries.find((entry) => entry.title === "春潮计划");
  const faction = world.entries.find((entry) => entry.title === "青石盟");
  assert.ok(event.relatedEntityIds.includes(faction.id));
  assert.equal("classification_audit" in event, false);
  // The event can be retrieved through its typed tag alone.
  event.relatedEntityIds = [];
  event.content = "本轮已完成。";
  event.tags = ["势力:独立检索词"];
  world.branches.find((branch) => branch.id === world.activeBranchId).checkpoints.find((point) => point.id === world.branches.find((branch) => branch.id === world.activeBranchId).headId).entries = world.entries;
  const freshEnv = makeEnv();
  freshEnv.DB.row = { ...env.DB.row, library_json: JSON.stringify({ ...(await readRowLibrary(env)), worlds: [world] }) };
  const pack = (await mcpCall(worker, freshEnv, "tools/call", { name: "prepare_turn", arguments: { include_player_preview: true, world_id: world.id, player_action: "调查独立检索词" } })).structuredContent;
  assert.match(pack.text, /春潮计划/);
  assert.match(pack.text, /势力:独立检索词/);
});

test("runtime clips long identities, excludes protagonist-only history, and reports hidden and rule excerpts", async () => {
  const bundled = await build({ stdin: { contents: 'export {compileRuntimeContext} from "./lib/runtime-compiler"; export {cloneDefaultLibrary} from "./lib/worldbook";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const { compileRuntimeContext, cloneDefaultLibrary } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library = cloneDefaultLibrary(), world = library.worlds[0];
  world.protagonistId = "entry-elara";
  world.entries.find((entry) => entry.id === world.protagonistId).content = "身份经历。".repeat(15000);
  const base = world.entries[0];
  for (let i = 0; i < 25; i++) world.entries.push({ ...base, id: `old-${i}`, type: "事件", title: `旧事${i}`, content: "主角旧事", tags: ["角色:艾拉拉·雾港"], relatedEntityIds: [world.protagonistId], triggers: [], pinned: false, mode: "keyword" });
  world.entries.push({ ...base, id: "hidden-test", type: "事件", title: "商会暗档", visibility: "gm_only", content: "秘密线索。".repeat(1000), tags: ["势力:灰潮商会"], triggers: [], pinned: false, mode: "keyword" });
  world.entries[0].content = "规则前言。".repeat(200) + "不得替玩家行动。";
  world.entries[0].tags = ["核心"];
  world.clock = { tick: 7, unit: "day", label: "第七日" };
  world.agendas = [{ id: "agenda-test", actor: "灰潮商会", objective: "满月前封锁航路", resources: [], obstacles: [], knownBy: [], status: "active", progress: 4, visibility: "gm_only", updatedAt: "2026-09-30" }];
  library.sessions = [];
  const pack = compileRuntimeContext(library, world.id, "艾拉拉·雾港调查灰潮商会", 6000);
  assert.ok(pack.estimated_tokens <= 6000);
  assert.equal(pack.hard_pin_over_budget, false);
  assert.ok(pack.truncated_ids.includes(`entry:${world.id}:entry-elara`));
  assert.ok(pack.truncated_ids.includes(`entry:${world.id}:hidden-test`));
  assert.match(pack.text, /第七日/);
  assert.match(pack.text, /满月前封锁航路/);
  assert.match(pack.rule_prompt.text, /不得替玩家行动/);
  assert.doesNotMatch(pack.player_text, /满月前封锁航路|秘密线索/);
  assert.equal(pack.related_ids.filter((id) => id.includes(":old-")).length, 0);
  assert.ok(pack.rule_prompt.source_entry_ids.includes(`entry:${world.id}:entry-rule`));
  assert.equal(pack.rule_prompt.complete, true);
  assert.ok(!pack.context_manifest.read_before_play.some((item) => item.arguments.id === `entry:${world.id}:entry-rule`));
  assert.match(pack.text, /续玩前补读检查/);
  assert.ok(pack.context_manifest.selection.some((item) => item.id === `entry:${world.id}:hidden-test` && item.status === "excerpt"));
});

test("context inspection is paged and default turn response avoids duplicate player text", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const args = { world_id: "world-mistport", player_action: "去旧海关询问灰潮商会", budget_tokens: 6000 };
  const compact = (await mcpCall(worker, env, "tools/call", { name: "prepare_turn", arguments: args })).structuredContent;
  assert.equal("player_text" in compact, false);
  assert.ok(compact.automatic_read);
  assert.equal("selection" in compact.context_manifest, false);
  assert.ok(compact.context_manifest.layer_usage.length > 0);
  assert.ok(compact.estimated_tokens <= args.budget_tokens);
  const full = (await mcpCall(worker, env, "tools/call", { name: "prepare_turn", arguments: { ...args, include_player_preview: true } })).structuredContent;
  assert.equal(full.text, compact.text);
  assert.ok(full.player_text);
  const revision = env.DB.row?.revision;
  const first = (await mcpCall(worker, env, "tools/call", { name: "inspect_turn_context", arguments: { ...args, limit: 1 } })).structuredContent;
  assert.equal(first.selection.length, 1);
  assert.equal(first.next_offset, 1);
  assert.equal("text" in first, false);
  assert.ok(first.selection[0].reason);
  const second = (await mcpCall(worker, env, "tools/call", { name: "inspect_turn_context", arguments: { ...args, limit: 1, offset: first.next_offset } })).structuredContent;
  assert.notDeepEqual(first.selection, second.selection);
  assert.equal(env.DB.row?.revision, revision);
});

test("automatic context reads critical documents in one snapshot and continues oversized pages", async () => {
  const bundled = await build({ stdin: { contents: 'export {prepareAutomaticContext} from "./lib/automatic-context"; export {cloneDefaultLibrary} from "./lib/worldbook";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const { prepareAutomaticContext, cloneDefaultLibrary } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library = cloneDefaultLibrary(), world = library.worlds[0];
  world.protagonistId = "entry-elara";
  const rule = world.entries.find((entry) => entry.type === "规则");
  rule.type = "其他";
  rule.content = "规则前言。".repeat(400) + "关键中段约束：不能替玩家做决定。" + "规则后文。".repeat(400);
  rule.tags = ["核心"];
  const snapshot = JSON.stringify(library);
  const full = prepareAutomaticContext(library, world.id, "继续", 6000, "https://worldbook.example");
  assert.ok(full.automatic_read.completed_ids.includes(`entry:${world.id}:${rule.id}`));
  assert.match(full.text, /关键中段约束：不能替玩家做决定/);
  assert.equal(full.context_manifest.read_before_play.length, 0);
  assert.equal(full.automatic_read.ready_for_play, true);
  assert.equal(full.read_workflow.status, "ready");
  assert.deepEqual(full.read_workflow.next_calls, []);
  assert.equal(JSON.stringify(library), snapshot);
  rule.content = "规则正文。".repeat(5000);
  const large = prepareAutomaticContext(library, world.id, "继续", 6000, "https://worldbook.example");
  assert.equal(large.automatic_read.ready_for_play, false);
  assert.ok(large.context_manifest.read_before_play.some((item) => item.arguments.id === `entry:${world.id}:${rule.id}` && item.arguments.offset_chars === 12000));
  assert.ok(large.automatic_read.added_chars <= 12000);
  assert.ok(large.automatic_read.read_count <= 6);
  assert.doesNotMatch(large.player_text, /自动补读/);
  assert.equal(large.read_workflow.status, "needs_context");
  const env = makeEnv(), worker = await loadWorker();
  env.DB.row = { owner_id: "site-owner", revision: 1, updated_at: "2026-10-05", library_json: JSON.stringify(library) };
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const before = JSON.stringify(env.DB.row);
  const pack = (await call("prepare_turn", { world_id: world.id })).structuredContent;
  const next = pack.read_workflow.next_calls[0];
  assert.equal(next.tool, "fetch_many");
  assert.equal(next.arguments.requests[0].offset_chars, 12000);
  assert.equal(next.arguments.requests[0].expected_read_version, pack.source_read_version);
  const result = await call(next.tool, next.arguments);
  assert.equal(result.isError, undefined, JSON.stringify(result));
  const page = JSON.parse(result.content[0].text).results[0];
  assert.equal(page.status, "ok");
  assert.equal(page.item.metadata.start_char, 12000);
  assert.ok(page.item.next_call.arguments.offset_chars > 12000);
  assert.equal(JSON.stringify(env.DB.row), before, "automatic handoff reads never write");
  world.premise += "资料已改动";
  env.DB.row.library_json = JSON.stringify(library);
  const stale = JSON.parse((await call(next.tool, next.arguments)).content[0].text).results[0];
  assert.equal(stale.status, "snapshot_changed");
  assert.equal(stale.item, undefined);
});

async function loadWorker() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}-${Math.random()}`);
  return (await import(workerUrl.href)).default;
}

class MemoryD1 {
  draftDb = (()=>{const db=new DatabaseSync(":memory:");db.exec(draftMigration);db.exec(autosaveMigration);return db;})();
  row = null;
  head = null;
  parts = new Map();
  receipts = new Map();
  events = new Map();
  failBatchAt = 0;

  prepare(query) {
    if (/worldbook_save_drafts|worldbook_autosave_/.test(query)) {
      const sqlite=this.draftDb; let args=[];
      return {get query(){return query;},get values(){return args;},bind(...values){args=values;return this;},async first(){return sqlite.prepare(query).get(...args)??null;},async all(){return {results:sqlite.prepare(query).all(...args),success:true};},async run(){return {success:true,meta:{changes:Number(sqlite.prepare(query).run(...args).changes)}};}};
    }
    const db = this;
    let values = [];
    return {
      get query() { return query; },
      get values() { return values; },
      bind(...nextValues) { values = nextValues; return this; },
      async first() {
        const row = db.row;
        if (/FROM worldbook_heads/i.test(query)) return db.head && db.head.owner_id === values[0] ? { ...db.head } : null;
        if (/FROM worldbook_mutations/i.test(query)) return db.receipts.get(values[0] + ":" + values[1]) ?? null;
        if (/SELECT library_json/i.test(query) && row && row.owner_id === values[0]) {
          return { library_json: row.library_json, revision: row.revision, updated_at: row.updated_at };
        }
        return null;
      },
      async all() {
        if (/FROM worldbook_events/i.test(query)) {
          return { results: [...db.events.values()].filter((item) => item.owner_id === values[0] && item.world_id === values[1])
            .sort((a, b) => b.revision - a.revision).slice(0, values[2]).map(({ event_json }) => ({ event_json })), success: true };
        }
        if (/FROM worldbook_parts/i.test(query)) {
          const results = [...db.parts.values()].filter((part) => part.owner_id === values[0])
            .sort((a, b) => a.kind.localeCompare(b.kind) || a.item_id.localeCompare(b.item_id) || a.part_index - b.part_index);
          return { results, success: true };
        }
        return { results: [], success: true };
      },
      async run() {
        if (/CREATE TABLE/i.test(query)) return { success: true, meta: { changes: 0 } };
        if (/INSERT OR IGNORE/i.test(query)) {
          if (db.row) return { success: true, meta: { changes: 0 } };
          db.row = { owner_id: values[0], library_json: values[1], revision: 1, updated_at: values[2] };
          return { success: true, meta: { changes: 1 } };
        }
        if (/UPDATE worldbook_libraries/i.test(query)) {
          const row = db.row;
          if (!row || row.owner_id !== values[2] || row.revision !== values[3]) {
            return { success: true, meta: { changes: 0 } };
          }
          db.row = { ...row, library_json: values[0], updated_at: values[1], revision: row.revision + 1 };
          return { success: true, meta: { changes: 1 } };
        }
        throw new Error(`Unexpected SQL in test: ${query}`);
      },
    };
  }

  async batch(statements) {
    if (statements.every(({query})=>/worldbook_autosave_/.test(query)&&!/worldbook_heads/.test(query))) {
      this.draftDb.exec("BEGIN");
      try {
        const results=statements.map(({query,values},index)=>{
          if(this.failBatchAt && index===this.failBatchAt){this.failBatchAt=0;throw new Error("Simulated autosave transaction interruption");}
          return {success:true,meta:{changes:Number(this.draftDb.prepare(query).run(...values).changes)}};
        });
        this.draftDb.exec("COMMIT");return results;
      } catch(error){this.draftDb.exec("ROLLBACK");throw error;}
    }
    const autosaveBuffers = this.draftDb.prepare("SELECT * FROM worldbook_autosave_buffers").all();
    const autosaveTurns = this.draftDb.prepare("SELECT * FROM worldbook_autosave_turns").all();
    const draftRows = this.draftDb.prepare("SELECT * FROM worldbook_save_drafts").all();
    const previousHead = this.head ? { ...this.head } : null;
    const previousParts = new Map(this.parts);
    const previousReceipts = new Map(this.receipts);
    const previousEvents = new Map(this.events);
    const results = [];
    try {
      for (const [index, { query, values }] of statements.entries()) {
        if (this.failBatchAt && !/^SELECT /i.test(statements[0].query) && index === this.failBatchAt) {
          this.failBatchAt = 0;
          throw new Error("Simulated D1 batch interruption");
        }
        let changes = 0;
        if (/^SELECT .* FROM worldbook_heads/i.test(query)) {
          results.push({ success: true, results: this.head?.owner_id === values[0] ? [{ ...this.head }] : [], meta: { changes: 0 } });
          continue;
        } else if (/^SELECT .* FROM worldbook_parts/i.test(query)) {
          results.push({ success: true, results: [...this.parts.values()].filter((part) => part.owner_id === values[0])
             .filter(part => {
              if (/part_index >=/.test(query)) return part.kind === values[1] && part.item_id === values[2] && part.part_index >= values[3] && part.part_index < values[3] + values[4];
              if (/kind \|\|/.test(query)) return JSON.parse(values[1]).includes(part.kind+":"+part.item_id);
              if (/kind IN/.test(query)) return ["world","directory"].includes(part.kind) && part.item_id === values[1];
              if (/kind = 'session'/.test(query)) return part.kind === "session" && JSON.parse(values[1]).includes(part.item_id);
              if (/kind = 'checkpoint'/.test(query)) return part.kind === "checkpoint" && part.item_id === values[1];
              return true;
            }).sort((a, b) => a.kind.localeCompare(b.kind) || a.item_id.localeCompare(b.item_id) || a.part_index - b.part_index), meta: { changes: 0 } });
          continue;
        } else if (/INSERT OR IGNORE INTO worldbook_heads/i.test(query)) {
          if (!this.head) {
            this.head = { world_ids: values[0], session_ids: values[1], active_world_id: values[2], deleted_world_ids: values[3], revision: values[4], write_token: values[5], updated_at: values[6], owner_id: values[7] };
            changes = 1;
          }
        } else if (/UPDATE worldbook_heads SET world_ids = json_insert/i.test(query)) {
          if (this.head?.owner_id === values[4]) {
            this.head = {...this.head, world_ids:JSON.stringify([...JSON.parse(this.head.world_ids), values[0]]), active_world_id:values[1], write_token:values[2], updated_at:values[3], revision:this.head.revision + 1};
            changes = 1;
          }
        } else if (/UPDATE worldbook_heads/i.test(query)) {
          if (this.head?.owner_id === values[7] && this.head.revision === values[8]) {
            this.head = { ...this.head, world_ids: values[0], session_ids: values[1], active_world_id: values[2], deleted_world_ids: values[3], revision: values[4], write_token: values[5], updated_at: values[6] };
            changes = 1;
          }
        } else if (/DELETE FROM worldbook_save_drafts/i.test(query)) {
          if(this.head?.owner_id===values[2] && this.head?.write_token===values[3]) changes=Number(this.draftDb.prepare("DELETE FROM worldbook_save_drafts WHERE owner_id = ? AND world_id = ?").run(values[0],values[1]).changes);
        } else if (/DELETE FROM worldbook_autosave_/i.test(query)) {
          if(this.head?.owner_id===values[2] && this.head?.write_token===values[3]){
            const table=query.match(/DELETE FROM (\w+)/i)[1];
            changes=Number(this.draftDb.prepare(`DELETE FROM ${table} WHERE owner_id = ? AND world_id = ?`).run(values[0],values[1]).changes);
          }
        } else if (/DELETE FROM worldbook_parts/i.test(query)) {
          if (this.head?.write_token === values[4]) for (const key of this.parts.keys()) {
            if (key.startsWith(values[0] + ":" + values[1] + ":" + values[2] + ":")) { this.parts.delete(key); changes++; }
          }
        } else if (/INSERT INTO worldbook_parts/i.test(query)) {
          if (this.head?.write_token === values[6]) {
            this.parts.set(values[0] + ":" + values[1] + ":" + values[2] + ":" + values[3], { owner_id: values[0], kind: values[1], item_id: values[2], part_index: values[3], payload: values[4] });
            changes = 1;
          }
        } else if (/INSERT INTO worldbook_mutations/i.test(query)) {
          if (this.head?.write_token === values[5]) {
            this.receipts.set(values[0] + ":" + values[1], { digest: values[2], revision: values[3] });
            changes = 1;
          }
        } else if (/INSERT OR IGNORE INTO worldbook_events/i.test(query)) {
          if (this.head?.write_token === values[6] && !this.events.has(values[0] + ":" + values[2])) {
            this.events.set(values[0] + ":" + values[2], { owner_id: values[0], world_id: values[1], mutation_id: values[2], event_json: values[3], revision: values[4] });
            changes = 1;
          }
        } else throw new Error(`Unexpected batch SQL: ${query}`);
        results.push({ success: true, meta: { changes } });
      }
      if (this.head && results[0].meta.changes) {
        const read = async (kind, id) => {
          const pieces = [...this.parts.values()].filter((part) => part.kind === kind && part.item_id === id).sort((a, b) => a.part_index - b.part_index).map((part) => part.payload);
          if (!pieces.length) throw new Error(`Missing ${kind}:${id}; available: ${[...this.parts.keys()].join(", ")}`);
          const value=JSON.parse(await decodeStoredJson(pieces.join("")));
          if(kind==="world") for(const branch of value.branches??[]) for(let i=0;i<branch.checkpoints.length;i++) {
            const point=branch.checkpoints[i];
            if(point.storageRef) branch.checkpoints[i]={...await read("checkpoint",point.storageRef),id:point.id};
          }
          return value;
        };
        const library = { version: 1, activeWorldId: this.head.active_world_id, deletedWorldIds: JSON.parse(this.head.deleted_world_ids),
          worlds: await Promise.all(JSON.parse(this.head.world_ids).map((id) => read("world", id))),
          sessions: await Promise.all(JSON.parse(this.head.session_ids).map((id) => read("session", id))) };
        this.row = { owner_id: this.head.owner_id, library_json: JSON.stringify(library), revision: this.head.revision, updated_at: this.head.updated_at };
      }
      return results;
    } catch (error) {
      this.draftDb.exec("DELETE FROM worldbook_save_drafts; DELETE FROM worldbook_autosave_turns; DELETE FROM worldbook_autosave_buffers;");
      for(const row of autosaveBuffers) this.draftDb.prepare(`INSERT INTO worldbook_autosave_buffers VALUES (${Object.keys(row).map(()=>"?").join(",")})`).run(...Object.values(row));
      for(const row of autosaveTurns) this.draftDb.prepare(`INSERT INTO worldbook_autosave_turns VALUES (${Object.keys(row).map(()=>"?").join(",")})`).run(...Object.values(row));
      for(const row of draftRows) this.draftDb.prepare("INSERT INTO worldbook_save_drafts VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(...Object.values(row));
      this.head = previousHead; this.parts = previousParts; this.receipts = previousReceipts; this.events = previousEvents;
      throw error;
    }
  }
}

function makeEnv() {
  return {
    ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
    DB: new MemoryD1(),
  };
}

async function readRowLibrary(env) {
  return JSON.parse(await decodeStoredJson(env.DB.row.library_json));
}

test("migrates legacy storage atomically, chunks large worlds, and updates only changed records", async () => {
  const bundled = await build({ entryPoints: [new URL("../db/worldbook-store.ts", import.meta.url).pathname], bundle: true, platform: "node", format: "esm", write: false });
  const { getStoredLibrary, putStoredLibrary, getMutationReceipt } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const db = new MemoryD1();
  const original = { version: 1, activeWorldId: "world-one", worlds: [
    { id: "world-one", name: "旧世界", genre: "", premise: "", entries: [] },
    { id: "world-two", name: "第二世界", genre: "", premise: "", entries: [] },
  ], sessions: [{ id: "session-old", worldId: "world-two", title: "旧记录", rawText: "保留", createdAt: "2026-01-01" }] };
  db.row = { owner_id: "site-owner", revision: 8, updated_at: "2026-01-01", library_json: JSON.stringify(original) };
  assert.equal((await getStoredLibrary(db)).revision, 8);
  const large = randomBytes(450_000).toString("base64");
  const next = { ...original, worlds: [{ ...original.worlds[0], premise: large }, original.worlds[1]] };
  const migrated = await putStoredLibrary(db, next, 8);
  assert.equal(migrated.revision, 9);
  const chunks = [...db.parts.values()].filter((part) => part.item_id === "world-one");
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((part) => part.payload.length <= 300_000));
  assert.equal((await getStoredLibrary(db)).library.worlds[0].premise, large);
  const oldWorldPart = db.parts.get("site-owner:world:world-two:0");
  const oldSessionPart = db.parts.get("site-owner:session:session-old:0");
  const changed = { ...next, worlds: [{ ...next.worlds[0], name: "改名" }, next.worlds[1]] };
  assert.equal((await putStoredLibrary(db, changed, 8)), null, "stale revisions must not overwrite newer changes");
  await putStoredLibrary(db, changed, 9, "site-owner", { id: "edit-test-001", digest: "digest-one" });
  assert.strictEqual(db.parts.get("site-owner:world:world-two:0"), oldWorldPart);
  assert.strictEqual(db.parts.get("site-owner:session:session-old:0"), oldSessionPart);
  assert.deepEqual(await getMutationReceipt(db, "edit-test-001"), { digest: "digest-one", revision: 10 });
  assert.equal((await getStoredLibrary(db)).library.worlds[0].name, "改名");
});

test("editor patch can be safely retried and does not rewrite other worlds", async () => {
  const env = makeEnv();
  globalThis.__testStorageEnv = env;
  const bundled = await build({
    entryPoints: [new URL("../app/api/library/route.ts", import.meta.url).pathname], bundle: true, platform: "node", format: "esm", write: false,
    plugins: [{ name: "cloudflare-test-env", setup(builder) {
      builder.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: "env", namespace: "test-env" }));
      builder.onLoad({ filter: /.*/, namespace: "test-env" }, () => ({ contents: "export const env = globalThis.__testStorageEnv;", loader: "js" }));
    } }],
  });
  const route = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const request = (method, body, minimal = false) => route[method](new Request("http://localhost/api/library", {
    method, headers: { "content-type": "application/json", "origin": "http://localhost", ...(minimal ? { prefer: "return=minimal" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }));
  const initial = { version: 1, activeWorldId: "world-a", worlds: [
    { id: "world-a", name: "A", genre: "", premise: "", entries: [] },
    { id: "world-b", name: "B", genre: "", premise: "", entries: [] },
  ], sessions: [] };
  assert.equal((await request("PUT", { library: initial, expected_revision: 0 })).status, 200);
  const untouched = env.DB.parts.get("site-owner:world:world-b:0");
  const payload = { mutation_id: "edit-patch-001", expected_revision: 1, worlds: [{ ...initial.worlds[0], name: "A2" }], sessions: [] };
  const first = await request("PATCH", payload);
  assert.equal(first.status, 200, await first.clone().text());
  assert.equal((await first.json()).revision, 2);
  const repeated = await request("PATCH", payload);
  assert.equal(repeated.status, 200);
  assert.equal((await repeated.json()).already_applied, true);
  assert.equal(env.DB.head.revision, 2);
  assert.strictEqual(env.DB.parts.get("site-owner:world:world-b:0"), untouched);
  const minimal = await request("PATCH", { ...payload, mutation_id: "edit-patch-003", expected_revision: 2, worlds: [{ ...initial.worlds[0], name: "A3" }] }, true);
  const receipt = await minimal.json();
  assert.equal(receipt.revision, 3);
  assert.equal(receipt.library, undefined);
  assert.equal((await (await request("GET")).json()).library.worlds[0].name, "A3");
  assert.equal((await request("PATCH", { ...payload, mutation_id: "edit-patch-002", worlds: [{ ...initial.worlds[0], name: "stale" }] })).status, 409);
  const deleted = await request("DELETE", { world_id: "world-a", expected_revision: 3 });
  assert.equal(deleted.status, 200, await deleted.clone().text());
  assert.equal((await deleted.json()).library.worlds[0].id, "world-b");
  assert.equal([...env.DB.parts.values()].some((part) => part.item_id === "world-a"), false);
});

test("GM secrets stay separate from player preview and unknown NPCs trigger a leak warning", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const secret = "艾拉拉真正目标是救妹妹";
  const committed = await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: {
    mutation_id: "gm-secret-test-01", world_id: "world-mistport", source_name: "测试",
    raw_text: `旁白：${secret}。洛恩暂不知道。她已经藏起第二把钥匙。`,
    session_title: "幕后目的", session_summary: "艾拉拉隐瞒目的", current_scene: "旧海关", open_threads: [],
    changes: [{ action: "update", type: "角色", title: "艾拉拉·雾港", target_id: "entry-elara",
      target_title: "艾拉拉·雾港", subtitle: "", facts: [secret], evidence: secret,
      confidence: "high", visibility: "gm_only", known_by: ["艾拉拉·雾港"],
      state_changes: [{ subject: "艾拉拉·雾港", field: "隐藏钥匙", to: "第二把钥匙", evidence: "她已经藏起第二把钥匙" }] }],
  } });
  assert.equal(committed.isError, undefined);
  const entry = (await readRowLibrary(env)).worlds[0].entries.find((item) => item.id === "entry-elara");
  assert.equal(entry.secretFacts[0].text, secret);
  assert.doesNotMatch(entry.content, /艾拉拉真正目标是救妹妹/);
  const pack = (await mcpCall(worker, env, "tools/call", { name: "prepare_turn", arguments: { include_player_preview: true, world_id: "world-mistport", player_action: "询问艾拉拉" } })).structuredContent;
  assert.match(pack.text, /艾拉拉真正目标是救妹妹/);
  assert.doesNotMatch(pack.player_text, /艾拉拉真正目标是救妹妹|第二把钥匙/);
  assert.ok(pack.gm_only_ids.includes("entry:world-mistport:entry-elara"));
  const knows = (await mcpCall(worker, env, "tools/call", { name: "inspect_character_knowledge", arguments: { world_id: "world-mistport", character: "艾拉拉·雾港" } })).structuredContent;
  const unaware = (await mcpCall(worker, env, "tools/call", { name: "inspect_character_knowledge", arguments: { world_id: "world-mistport", character: "洛恩" } })).structuredContent;
  assert.equal(knows.known_secrets[0].fact, secret);
  assert.equal(unaware.known_secrets.length, 0);
  const check = (await mcpCall(worker, env, "tools/call", { name: "validate_turn", arguments: { world_id: "world-mistport", proposed_text: `洛恩：${secret}`, state_changes: [] } })).structuredContent;
  assert.ok(check.warnings.some((warning) => warning.kind === "knowledge"));
  const safe = (await mcpCall(worker, env, "tools/call", { name: "validate_turn", arguments: { world_id: "world-mistport", proposed_text: `艾拉拉·雾港：${secret}`, state_changes: [] } })).structuredContent;
  assert.equal(safe.warnings.some((warning) => warning.kind === "knowledge"), false);
});

test("offscreen plans advance only after confirmation and rewind with their branch", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const created = (await call("create_world_agenda", {
    world_id: "world-mistport", actor: "灰潮商会", objective: "找回无眠黑戒",
    resources: ["港口情报网"], obstacles: ["洛恩的藏身处不明"], visibility: "gm_only", known_by: ["商会会长"],
  })).structuredContent;
  const before = (await call("list_world_agendas", { world_id: "world-mistport" })).structuredContent;
  assert.equal(before.agendas.length, 1);
  assert.equal(before.agendas[0].progress, 0);
  const outcome = {
    agenda_id: created.agenda_id, outcome: "progress", progress_delta: 2,
    description: "商会沿港口追查，但只找到一条模糊线索", causes: ["情报网覆盖码头", "洛恩尚未暴露确切位置"],
    visibility: "gm_only", known_by: ["商会会长"],
  };
  const draft = (await call("prepare_world_advance", {
    world_id: "world-mistport", ticks: 1, unit: "day", label: "第二日", outcomes: [outcome],
  }));
  assert.equal(draft.isError, undefined);
  assert.equal((await call("list_world_agendas", { world_id: "world-mistport" })).structuredContent.clock.tick, 0);
  const payload = draft.structuredContent.commit_payload;
  const first = (await call("commit_world_advance", payload)).structuredContent;
  assert.equal(first.verified, true);
  assert.equal(first.clock.tick, 1);
  const repeated = (await call("commit_world_advance", payload)).structuredContent;
  assert.equal(repeated.already_committed, true);
  assert.equal(repeated.revision, first.revision);
  const after = (await call("list_world_agendas", { world_id: "world-mistport" })).structuredContent;
  assert.equal(after.agendas[0].progress, 2);
  assert.equal(after.agendas[0].status, "active");
  const stale = await call("commit_world_advance", { ...payload, advance_id: "stale-card-test", outcomes: [{ ...outcome, outcome: "failed", progress_delta: -1 }] });
  assert.equal(stale.isError, true);
  const packResponse = await call("prepare_turn", { include_player_preview: true, world_id: "world-mistport", player_action: "询问商会消息" });
  assert.ok(packResponse.structuredContent, JSON.stringify(packResponse));
  const pack = packResponse.structuredContent;
  assert.match(pack.text, /港口追查/);
  assert.doesNotMatch(pack.player_text, /港口追查|找回无眠黑戒/);
  const undone = await call("rewind_branch", { world_id: "world-mistport" });
  assert.equal(undone.isError, undefined);
  const restored = (await call("list_world_agendas", { world_id: "world-mistport" })).structuredContent;
  assert.equal(restored.clock.tick, 0);
  assert.equal(restored.agendas[0].progress, 0);
  assert.equal(restored.recent_events.length, 0);
});

test("recap follows the active branch and comparison links divergent original sessions", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const world_id = "world-mistport";
  const commit = async (mutation_id, title, location) => {
    const raw_text = `旁白：艾拉拉到达${location}。`;
    const response = await call("commit_story_update", {
      mutation_id, world_id, source_name: "测试记录", raw_text,
      session_title: title, session_summary: raw_text, current_scene: location, open_threads: [`调查${location}`],
      changes: [{ action: "update", type: "角色", title: "艾拉拉·雾港", target_id: "entry-elara",
        target_title: "艾拉拉·雾港", subtitle: "", facts: [`到达${location}`], evidence: `艾拉拉到达${location}`,
        confidence: "high", certainty: "confirmed", state_changes: [{ subject: "艾拉拉·雾港", field: "位置", to: location, evidence: `艾拉拉到达${location}` }] }],
    });
    assert.equal(response.isError, undefined, JSON.stringify(response));
  };
  await commit("recap-shared-0001", "共同开场", "码头");
  const first = (await call("list_branches", { world_id })).structuredContent;
  const mainId = first.active_branch_id;
  const sharedCount = (await readRowLibrary(env)).worlds[0].branches.find((branch) => branch.id === mainId).checkpoints.at(-1).sessionIds.length;
  const branchId = (await call("create_branch", { world_id, name: "另一种选择" })).structuredContent.branch_id;
  await commit("recap-alt-0002", "另一线去酒馆", "酒馆");
  assert.equal((await readRowLibrary(env)).worlds[0].stateEvents.at(-1)?.to, "酒馆");
  const otherRecap = (await call("recap_world", { world_id, limit: 6 })).structuredContent;
  assert.equal(otherRecap.timeline[0].session_id, "session-recap-alt-0002");
  assert.equal(otherRecap.timeline[0].state_changes[0].to, "酒馆");
  await call("switch_branch", { world_id, branch_id: mainId });
  await commit("recap-main-0003", "主线去灯塔", "灯塔");
  const recap = (await call("recap_world", { world_id, limit: 6 })).structuredContent;
  assert.equal(recap.timeline[0].session_id, "session-recap-main-0003");
  assert.equal(recap.timeline[0].state_changes[0].to, "灯塔");
  assert.equal(recap.timeline.some((item) => item.session_id === "session-recap-alt-0002"), false);
  const compared = (await call("compare_world_branches", { world_id, left_branch_id: mainId, right_branch_id: branchId })).structuredContent;
  assert.equal(compared.shared_session_count, sharedCount);
  assert.equal(compared.last_shared_session_id, "session-recap-shared-0001");
  assert.deepEqual(compared.left.unique_session_ids, ["session-recap-main-0003"]);
  assert.deepEqual(compared.right.unique_session_ids, ["session-recap-alt-0002"]);
  assert.ok(compared.state_differences.some((item) => item.field === "位置" && item.left === "灯塔" && item.right === "酒馆"));
  const stored = await readRowLibrary(env);
  assert.ok(stored.sessions.some((session) => session.id === "session-recap-alt-0002" && session.rawText.includes("酒馆")));
});

test("canonical rename, entity refs, HEAD pins and audit survive historical names", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const world_id = "world-mistport";
  const protagonist = (await call("set_world_protagonist", { world_id, entity_ref: `entry:${world_id}:entry-elara` })).structuredContent;
  assert.equal(protagonist.protagonist_id, "entry-elara");
  assert.equal((await call("set_world_protagonist", { world_id, entity_ref: `https://worldbook.example/?world=${world_id}#entry-elara` })).structuredContent.protagonist_id, "entry-elara");
  const story = (mutation_id, title, current_scene, target_id, secret = false) => ({
    mutation_id, world_id, source_name: "回归测试", raw_text: `旁白：艾拉拉·雾港抵达${current_scene}。她知道${secret ? "暗门密码为青铜七" : "自己身在此地"}。`,
    session_title: title, session_summary: `${title}，艾拉拉·雾港抵达${current_scene}。`, current_scene, open_threads: ["调查皇族"],
    changes: [{ action: "update", type: "角色", title: "艾拉拉·雾港", target_id, target_title: "艾拉拉·雾港", subtitle: "",
      facts: [secret ? "暗门密码为青铜七" : `抵达${current_scene}`], evidence: `艾拉拉·雾港抵达${current_scene}`,
      confidence: "high", certainty: "confirmed", visibility: secret ? "gm_only" : "public", known_by: secret ? ["苏昭月"] : [],
      state_changes: secret ? [] : [{ subject_id: target_id, subject: "艾拉拉·雾港", field: "位置", to: current_scene, evidence: `艾拉拉·雾港抵达${current_scene}` }] }],
  });
  assert.equal((await call("commit_story_update", story("canonical-old-001", "旧名时的战斗", "雾港战场", "entry-elara"))).isError, undefined);
  const mainBranch = (await call("list_branches", { world_id })).structuredContent.branches[0];
  const before = mainBranch.head_id;
  const renamed = await call("rename_entity", { world_id, entity_ref: `entry:${world_id}:entry-elara`, new_canonical_title: "苏昭月", expected_checkpoint_id: before, mutation_id: "rename-elara-001" });
  assert.equal(renamed.isError, undefined, JSON.stringify(renamed));
  assert.equal((await call("rename_entity", { world_id, entity_ref: "entry-elara", new_canonical_title: "苏昭月", expected_checkpoint_id: before, mutation_id: "rename-elara-001" })).structuredContent.already_committed, true);
  const historicalBranch = (await call("create_branch", { world_id, name: "旧名时的另一线", checkpoint_id: before })).structuredContent.branch_id;
  assert.equal((await readRowLibrary(env)).worlds[0].entries.find((entry) => entry.id === "entry-elara").title, "苏昭月");
  assert.ok(historicalBranch);
  await call("switch_branch", { world_id, branch_id: mainBranch.id });
  const oldName = JSON.parse((await call("search", { world_id, query: "艾拉拉·雾港" })).content[0].text);
  assert.ok(oldName.results.some((item) => item.kind === "entry" && item.id.endsWith(":entry-elara") && item.title.includes("苏昭月")));
  const source = JSON.parse((await call("fetch", { id: `session:${world_id}:session-canonical-old-001`, max_chars: 8000 })).content[0].text);
  assert.match(source.text, /艾拉拉·雾港抵达雾港战场/);
  assert.ok(source.metadata.historical_name_resolution.some((item) => item.name_in_source === "艾拉拉·雾港" && item.current_canonical_title === "苏昭月"));
  const moved = await call("commit_story_update", story("canonical-new-002", "抵达燕都", "燕都", `entry:${world_id}:entry-elara`));
  assert.equal(moved.isError, undefined, JSON.stringify(moved));
  const hidden = await call("commit_story_update", story("canonical-secret-003", "暗门秘密", "燕都", "entry-elara", true));
  assert.equal(hidden.isError, undefined, JSON.stringify(hidden));
  const world = (await readRowLibrary(env)).worlds[0];
  assert.equal(world.entries.filter((entry) => entry.id === "entry-elara").length, 1);
  assert.equal(world.entries.find((entry) => entry.id === "entry-elara").title, "苏昭月");
  assert.equal(world.stateEvents.at(-1).subject, "苏昭月");
  const pack = (await call("prepare_turn", { include_player_preview: true, world_id, player_action: "旧战斗和燕都如今如何？" })).structuredContent;
  assert.equal(pack.authoritative_head.current_scene, "燕都");
  assert.match(pack.text, /AUTHORITATIVE_HEAD[\s\S]*当前场景：燕都/);
  assert.match(pack.text, /主角人物卡[\s\S]*苏昭月/);
  assert.match(pack.text, /C RECENT_TIMELINE[\s\S]*旧名时的战斗/);
  assert.match(pack.text, /暗门密码为青铜七/);
  assert.doesNotMatch(pack.player_text, /暗门密码为青铜七/);
  const audit = (await call("inspect_world_mutations", { world_id, limit: 5 })).structuredContent.mutations;
  assert.ok(audit.some((event) => event.kind === "rename" && event.changesApplied.includes("entry-elara")));
  assert.ok(audit.some((event) => event.mutationId === "canonical-new-002" && event.statesApplied.length === 1 && event.resultRevision === event.baseRevision + 1));
  const bundled = await build({ entryPoints: [new URL("../lib/runtime-compiler.ts", import.meta.url).pathname], bundle: true, platform: "node", format: "esm", write: false });
  const { compileRuntimeContext } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const tiny = compileRuntimeContext(await readRowLibrary(env), world_id, "回顾旧战斗", 160);
  assert.match(tiny.text, /当前场景：燕都[\s\S]*当前主角人物卡[\s\S]*苏昭月/);
  assert.match(tiny.text, /苏昭月｜位置：燕都/);
  assert.equal(tiny.hard_pin_over_budget, true);
});

test("interrupted atomic batch leaves no session, state or checkpoint", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const original = (await mcpCall(worker, env, "tools/call", { name: "list_branches", arguments: { world_id: "world-mistport" } })).structuredContent;
  env.DB.failBatchAt = 2;
  const args = {
    mutation_id: "rollback-atomic-001", world_id: "world-mistport", source_name: "测试", raw_text: "旁白：艾拉拉抵达灯塔。",
    session_title: "意外中断", session_summary: "抵达灯塔", current_scene: "灯塔", open_threads: [],
    changes: [{ action: "update", type: "角色", title: "艾拉拉·雾港", target_id: "entry-elara", target_title: "艾拉拉·雾港", subtitle: "",
      facts: ["抵达灯塔"], evidence: "艾拉拉抵达灯塔", confidence: "high", certainty: "confirmed",
      state_changes: [{ subject: "艾拉拉·雾港", field: "位置", to: "灯塔", evidence: "艾拉拉抵达灯塔" }] }],
  };
  const failed = await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: args });
  assert.equal(failed.isError, true);
  assert.equal(env.DB.head, null);
  assert.equal(env.DB.parts.size, 0);
  assert.equal(env.DB.events.size, 0);
  const after = (await mcpCall(worker, env, "tools/call", { name: "list_branches", arguments: { world_id: "world-mistport" } })).structuredContent;
  assert.equal(after.branches[0].head_id, original.branches[0].head_id);
  assert.equal((await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: args })).structuredContent.verified, true);
});

test("twenty recent events outrank many old high-tier rules in the runtime digest", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  await mcpCall(worker, env, "tools/call", { name: "set_world_protagonist", arguments: { world_id: "world-mistport", entity_ref: "entry-elara" } });
  await mcpCall(worker, env, "tools/call", { name: "create_branch", arguments: { world_id: "world-mistport", name: "近期事件测试" } });
  const library = await readRowLibrary(env);
  const world = library.worlds[0];
  const activeBranch = world.branches.find((branch) => branch.id === world.activeBranchId);
  const head = activeBranch.checkpoints.find((point) => point.id === activeBranch.headId);
  head.currentScene = "燕都内城";
  for (let index = 0; index < 20; index++) {
    const id = `session-recent-${index}`;
    library.sessions.push({ id, worldId: world.id, title: `最近第${index}轮`, sourceName: "测试", rawText: `燕都第${index}轮`, summary: `主角在燕都处理第${index}项事务`, currentScene: "燕都内城", openThreads: [], changeCount: 0, createdAt: new Date(2026, 8, index + 1).toISOString() });
    head.sessionIds.push(id);
  }
  for (let index = 0; index < 35; index++) world.entries.push({ id: `entry-old-rule-${index}`, type: "规则", title: `第一幕开档协议${index}`, subtitle: "", content: "旧战斗关键词与开档协议。".repeat(100), tags: [], triggers: ["燕都"], priority: 100, mode: "always", pinned: true, tier: "high", memoryKind: "fixed", certainty: "confirmed", createdAt: "2020-01-01", updatedAt: "2020-01-01" });
  head.entries = structuredClone(world.entries);
  const bundled = await build({ entryPoints: [new URL("../lib/runtime-compiler.ts", import.meta.url).pathname], bundle: true, platform: "node", format: "esm", write: false });
  const { compileRuntimeContext } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const pack = compileRuntimeContext(library, world.id, "继续燕都", 1050);
  assert.equal(pack.authoritative_head.current_scene, "燕都内城");
  assert.match(pack.text, /最近第19轮/);
  assert.match(pack.text, /主角人物卡[\s\S]*艾拉拉·雾港/);
  assert.doesNotMatch(pack.text, /第一幕开档协议/);
  assert.equal(pack.rule_prompt.complete, true);
  assert.match(pack.rule_prompt.text, /第一幕开档协议34/);
  assert.ok(!pack.omitted_ids.some((id) => id.includes("entry-old-rule-")));
});

test("a directly named event outranks old events linked to the protagonist", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  await mcpCall(worker, env, "tools/call", { name: "set_world_protagonist", arguments: { world_id: "world-mistport", entity_ref: "entry-elara" } });
  await mcpCall(worker, env, "tools/call", { name: "create_branch", arguments: { world_id: "world-mistport", name: "关联事件测试" } });
  const library = await readRowLibrary(env);
  const world = library.worlds[0];
  for (let index = 0; index < 25; index++) world.entries.push({
    id: `entry-old-${index}`, type: "事件", title: `旧事${index}`, subtitle: "",
    content: `艾拉拉经历的第${index}件旧事。`.repeat(100), tags: [], relatedEntityIds: ["entry-elara"], triggers: [],
    priority: 55, mode: "keyword", pinned: false, createdAt: "2020-01-01", updatedAt: "2020-01-01",
  });
  world.entries.push({ id: "entry-new-clue", type: "事件", title: "青石线索", subtitle: "", content: "艾拉拉发现青石线索。", tags: [], relatedEntityIds: ["entry-elara"], triggers: [], priority: 55, mode: "keyword", pinned: false, createdAt: "2026-09-01", updatedAt: "2026-09-01" });
  const branch = world.branches.find((item) => item.id === world.activeBranchId);
  branch.checkpoints.find((point) => point.id === branch.headId).entries = structuredClone(world.entries);
  const bundled = await build({ entryPoints: [new URL("../lib/runtime-compiler.ts", import.meta.url).pathname], bundle: true, platform: "node", format: "esm", write: false });
  const { compileRuntimeContext } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const pack = compileRuntimeContext(library, world.id, "艾拉拉调查青石线索", 16000);
  assert.match(pack.text, /AUTHORITATIVE_HEAD[\s\S]*青石线索/);
  assert.ok(pack.context_manifest.included_entry_ids.includes(`entry:${world.id}:entry-new-clue`));
  assert.ok(pack.context_manifest.included_entry_ids.filter((id) => id.includes("entry-old-")).length < 12);
});

const ctx = { waitUntil() {}, passThroughOnException() {} };

test("matches aliases, isolates claims, guards exact undo and preserves merged history", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const base = { world_id: "world-mistport", source_name: "测试", raw_text: "旁白确认艾拉拉的别名是小艾，她已经到达港口。这里是完整来源。", session_title: "登记别名", session_summary: "登记同一人物别名", current_scene: "港口", open_threads: [] };
  const change = { action: "update", type: "角色", title: "艾拉拉·雾港", target_title: "艾拉拉·雾港", subtitle: "", facts: ["别名小艾"], evidence: "艾拉拉的别名是小艾", confidence: "high", aliases: ["小艾"], tier: "high", memory_kind: "fixed", certainty: "confirmed", classification_reason: "明确身份别名，长期保留，原文已确认", known_by: [], applies_to: [] };
  const first = await call("commit_story_update", { ...base, mutation_id: "integrity-first", changes: [change] });
  assert.equal(first.isError, undefined);
  const prepared = await call("review_story_update", { ...base, changes: [{ ...change, action: "new", title: "小艾", target_title: "", aliases: [] }] });
  assert.equal(prepared.structuredContent.review.changes[0].action, "update");
  assert.equal(prepared.structuredContent.review.changes[0].target_id, "entry-elara");
  const claims = await call("commit_story_update", { ...base, mutation_id: "integrity-claims", changes: [{ ...change, action: "conflict", conflict_kind: "claims", state_changes: [{ subject: "艾拉拉·雾港", field: "位置", to: "远海", evidence: "有人声称" }] }] });
  assert.equal(claims.isError, undefined);
  assert.equal((await readRowLibrary(env)).worlds[0].stateEvents.length, 0);
  const blocked = await call("commit_story_update", { ...base, mutation_id: "integrity-blocked", changes: [{ ...change, action: "conflict", conflict_kind: "branch_divergence" }] });
  assert.equal(blocked.isError, true);
  const health = (await call("inspect_world_health", { world_id: base.world_id })).structuredContent;
  const wrong = await call("undo_story_update", { world_id: base.world_id, mutation_id: "integrity-first", expected_checkpoint_id: health.checkpoint_id });
  assert.equal(wrong.isError, true);
  const undone = await call("undo_story_update", { world_id: base.world_id, mutation_id: health.mutation_id, expected_checkpoint_id: health.checkpoint_id });
  assert.equal(undone.isError, undefined);
  const replay = await call("undo_story_update", { world_id: base.world_id, mutation_id: health.mutation_id, expected_checkpoint_id: health.checkpoint_id });
  assert.equal(replay.isError, true);
  await call("commit_story_update", { ...base, mutation_id: "integrity-duplicate", changes: [{ ...change, action: "new", title: "蒙面商人", target_title: "", aliases: [], facts: ["曾经戴面具"] }] });
  const data = await readRowLibrary(env);
  const duplicate = data.worlds[0].entries.find((entry) => entry.title === "蒙面商人");
  const beforeMerge = (await call("inspect_world_health", { world_id: base.world_id })).structuredContent;
  const merged = await call("merge_world_entities", { world_id: base.world_id, source_id: duplicate.id, target_id: "entry-elara", expected_checkpoint_id: beforeMerge.checkpoint_id });
  assert.equal(merged.isError, undefined);
  const after = (await readRowLibrary(env)).worlds[0];
  assert.equal(after.entries.some((entry) => entry.id === duplicate.id), false);
  assert.match(after.entries.find((entry) => entry.id === "entry-elara").content, /曾经戴面具/);
  await call("rewind_branch", { world_id: base.world_id });
  assert.equal((await readRowLibrary(env)).worlds[0].entries.some((entry) => entry.id === duplicate.id), true);
});

async function mcpCall(worker, env, method, params, id = 1) {
  params=legacyTurnParams(method,params);
  const response = await worker.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": "2025-11-25",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    }),
    env,
    ctx,
  );
  assert.equal(response.status, 200, await response.clone().text());
  const payload = await response.json();
  assert.equal(payload.jsonrpc, "2.0");
  assert.equal(payload.id, id);
  assert.equal(payload.error, undefined);
  return payload.result;
}

test("server-renders the world archive with a current bookmark", async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    makeEnv(),
    ctx,
  );

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const html = await response.text();
  assert.match(html, /<title>Worldbook · RPG 世界书<\/title>/i);
  assert.match(html, /导入新剧情/);
  assert.match(html, /每个世界，都有来路/);
  assert.match(html, /当前世界进度/);
  assert.match(html, new RegExp(`(?:<!-- -->)?${APP_RELEASE}`));
  assert.match(html, /href="\/guide"/);
  assert.match(html, /设置/);
  assert.doesNotMatch(html, /快速整理|深度整理/);
  assert.doesNotMatch(html, /codex-preview|SkeletonPreview|Your site is taking shape/);
});

test("serves the usage guide and exposes the same workflows to Chat", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const page = await worker.fetch(new Request("http://localhost/guide", {
    headers: { accept: "text/html" },
  }), env, ctx);
  assert.equal(page.status, 200);
  const html = await page.text();
  for (const title of ["自动存档与手动审核", "接续 RPG", "幕后计划与时间推进", "回顾、分支与回滚", "纠错、命名与备份"]) assert.match(html, new RegExp(title));
  assert.match(html, new RegExp(`(?:<!-- -->)?${APP_RELEASE}`));
  const overview = await mcpCall(worker, env, "tools/call", { name: "get_usage_guide", arguments: { topic: "overview" } });
  assert.equal(overview.structuredContent.topics.length, 6);
  const story = await mcpCall(worker, env, "tools/call", { name: "get_usage_guide", arguments: { topic: "story" } });
  assert.equal(story.structuredContent.topic.title, "自动存档与手动审核");
  assert.match(story.structuredContent.topic.steps.join(" "), /save_story_update/);
  assert.match(story.structuredContent.topic.steps.join(" "), /闲聊/);
  const list = await mcpCall(worker, env, "resources/list", {});
  assert.ok(list.resources.some((item) => item.uri === `worldbook://guide/${APP_RELEASE}`));
  const resource = await mcpCall(worker, env, "resources/read", { uri: `worldbook://guide/${APP_RELEASE}` });
  assert.equal(JSON.parse(resource.contents[0].text).topics.length, 6);
});

test("exposes a standards-based MCP tool list and review resource", async () => {
  const routeSource = await readFile(new URL("../app/mcp/route.ts", import.meta.url), "utf8");
  assert.match(routeSource, /export const POST = handle/);
  assert.match(routeSource, /export const GET = handle/);

  const worker = await loadWorker();
  const env = makeEnv();
  const initialized = await mcpCall(worker, env, "initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  });
  assert.equal(initialized.serverInfo.name, "Worldbook RPG 世界书");
  assert.equal(initialized.serverInfo.version, APP_VERSION);

  const listed = await mcpCall(worker, env, "tools/list", {});
  assert.deepEqual(listed.tools.map((tool) => tool.name), [
    "save_world_design", "inspect_world_design", "repair_story_draft",
    "read_story_history", "archive_checkpoint_batch", "inspect_storage_status",
    "get_usage_guide",
    "search",
    "fetch",
    "fetch_many",
    "read_world_rules",
    "get_world_changes",
    "create_world",
    "inspect_commit_status",
    "stage_story_turn",
    "prepare_autosave",
    "resume_world",
    "prepare_turn",
    "inspect_turn_context",
    "inspect_character_knowledge",
    "set_world_protagonist",
    "rename_entity",
    "list_world_agendas",
    "create_world_agenda",
    "prepare_world_advance",
    "commit_world_advance",
    "validate_turn",
    "recap_world",
    "compare_world_branches",
    "inspect_world_mutations",
    "list_branches",
    "create_branch",
    "switch_branch",
    "rewind_branch",
    "inspect_world_health",
    "inspect_memory_maintenance",
    "restore_memory",
    "merge_world_entities",
    "undo_story_update",
    "prepare_story_update",
    "review_story_update",
    "save_world_rules",
    "set_world_save_policy",
    "inspect_story_drafts",
    "revise_story_draft",
    "discard_story_draft",
    "save_story_draft",
    "save_story_update",
    "commit_story_update",
  ]);
  const prepareTool = listed.tools.find((tool) => tool.name === "review_story_update");
  assert.equal(prepareTool._meta.ui.resourceUri, `ui://worldbook/story-review-${APP_RELEASE}.html`);
  const advanceTool = listed.tools.find((tool) => tool.name === "prepare_world_advance");
  assert.equal(advanceTool._meta.ui.resourceUri, `ui://worldbook/world-advance-${APP_RELEASE}.html`);
  assert.deepEqual(listed.tools.find((tool) => tool.name === "commit_world_advance")._meta.ui.visibility, ["app"]);
  const advanceResource = await mcpCall(worker, env, "resources/read", { uri: `ui://${LEGACY_NAMESPACE}/world-advance-v57.html` });
  assert.match(advanceResource.contents[0].text, /确认推进时间/);
  const advanceScript = advanceResource.contents[0].text.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(advanceScript);
  assert.doesNotThrow(() => new Function(advanceScript));
  assert.ok(prepareTool.inputSchema.properties.changes.items.properties.tier);
  assert.ok(prepareTool.inputSchema.properties.changes.items.properties.memory_kind);
  assert.ok(prepareTool.inputSchema.properties.changes.items.properties.certainty);
  assert.ok(prepareTool.inputSchema.properties.changes.items.properties.classification_reason);
  for (const field of ["tier", "memory_kind", "certainty", "classification_reason", "known_by", "applies_to"]) {
    assert.ok(!prepareTool.inputSchema.properties.changes.items.required?.includes(field), `${field} should be optional with a safe fallback`);
  }
  assert.equal(prepareTool.inputSchema.properties.changes.items.additionalProperties, false);
  assert.equal(prepareTool.inputSchema.properties.changes.items.properties.state_changes.items.additionalProperties, false);
  for (const field of ["classification_audit", "evidence_match", "review_level", "attention_reasons", "classification_overridden"]) {
    assert.ok(prepareTool.inputSchema.properties.changes.items.properties[field], `${field} must be accepted for old cards`);
  }
  const commitTool = listed.tools.find((tool) => tool.name === "commit_story_update");
  assert.deepEqual(commitTool._meta.ui.visibility, ["app"]);
  assert.ok(commitTool.inputSchema.properties.expected_revision);
  assert.ok(commitTool.inputSchema.properties.base_checkpoint_id);
  for (const field of ["classification_audit", "evidence_match", "review_level", "attention_reasons"]) {
    assert.ok(commitTool.inputSchema.properties.changes.items.properties[field], `${field} must be accepted for old cards`);
  }
  assert.equal(commitTool.inputSchema.properties.changes.items.additionalProperties, false);

  const resource = await mcpCall(worker, env, "resources/read", { uri: `ui://${LEGACY_NAMESPACE}/story-review-v57.html` });
  assert.equal(resource.contents[0].mimeType, "text/html;profile=mcp-app");
  assert.match(resource.contents[0].text, /确认写入/);
  assert.match(resource.contents[0].text, /<details class="review-details" hidden><summary>展开审核内容/);
  assert.ok(resource.contents[0].text.indexOf('id="approval"') > resource.contents[0].text.indexOf('id="changes"'));
  assert.ok(resource.contents[0].text.indexOf('<footer>') > resource.contents[0].text.indexOf('id="approval"'));
  assert.match(resource.contents[0].text, /approval.append\(warningLabel\)/);
  assert.doesNotMatch(resource.contents[0].text, /我已核对这些提示/);
  assert.match(resource.contents[0].text, /调整分类/);
  assert.match(resource.contents[0].text, /常规变化/);
  assert.match(resource.contents[0].text, /selection-count/);
  assert.match(resource.contents[0].text, /系统复核/);
  assert.match(resource.contents[0].text, /原文证据与分类依据/);
  assert.match(resource.contents[0].text, /state\.busy \|\| state\.complete/);
  assert.match(resource.contents[0].text, new RegExp(`审核 ${APP_RELEASE}`));
  const previousVersion = await mcpCall(worker, env, "resources/read", { uri: `ui://${LEGACY_NAMESPACE}/story-review-v29.html` });
  assert.equal(previousVersion.contents[0].text, resource.contents[0].text);
  const previous = await mcpCall(worker, env, "resources/read", { uri: `ui://${LEGACY_NAMESPACE}/story-review-v20.html` });
  assert.equal(previous.contents[0].text, resource.contents[0].text);
  const legacy = await mcpCall(worker, env, "resources/read", { uri: `ui://${LEGACY_NAMESPACE}/story-review-v1.html` });
  assert.equal(legacy.contents[0].text, resource.contents[0].text);
  assert.match(resource.contents[0].text, /需要你核对/);
  assert.match(resource.contents[0].text, /controls\.hidden = true/);
  const widget = resource.contents[0].text;
  const projection = widget.match(/function commitChange\(base, reviewed\) \{[\s\S]*?\n[ ]{6}\}\n[ ]{6}function makeSelect/);
  assert.ok(projection, "review widget should project commit fields explicitly");
  const sanitize = runInNewContext(`${projection[0].replace(/\n[ ]{6}function makeSelect$/, "")}; commitChange`);
  const base = {
    action: "new", type: "事件", title: "测试", subtitle: "", facts: ["事实"], evidence: "证据", confidence: "high", target_title: "",
    tier: "medium", memory_kind: "event", certainty: "confirmed", classification_reason: "原文确认", known_by: [], applies_to: [],
    state_changes: [{ subject: "测试", field: "位置", to: "门口", evidence: "证据", evidence_match: { quality: "exact", score: 1 } }],
    classification_audit: { requested: "high", applied: "medium", changed: true, reason: "复核" },
    evidence_match: { quality: "exact", score: 1 }, review_level: "attention", attention_reasons: ["复核"], classification_overridden: true,
  };
  const clean = JSON.parse(JSON.stringify(sanitize(base, { ...base, tier: "low", classification_overridden: true })));
  assert.equal(clean.tier, "low");
  assert.equal(sanitize(base, { ...base, tier: "auto" }).tier, "auto");
  assert.ok(commitTool.inputSchema.properties.changes.items.properties.tier.enum.includes("auto"));
  assert.match(widget, /自动 · 提交时重新分级/);
  for (const field of ["classification_audit", "evidence_match", "review_level", "attention_reasons", "classification_overridden"]) {
    assert.equal(field in clean, false, `${field} must not reach the host connector`);
  }
  assert.equal("evidence_match" in clean.state_changes[0], false);
  assert.ok(Object.keys(clean).every((key) => key in commitTool.inputSchema.properties.changes.items.properties));
  assert.match(resource.contents[0].text, /已写入并校验/);
  assert.match(resource.contents[0].text, /item\[property\] = select\.value/);
  assert.match(resource.contents[0].text, /changes:selectedChanges/);
  assert.match(resource.contents[0].text, /state\.commitPayload\.changes/);
  assert.match(resource.contents[0].text, /output\.commit_payload/);
  assert.match(resource.contents[0].text, /window\.parent\.postMessage/);
  const widgetScript = resource.contents[0].text.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(widgetScript));
});

test("accepts review-only fields and omitted classifications without storing them", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const base = {
    world_id: "world-mistport", raw_text: "旁白：旧港的钟声响了，守门人声称黑戒会发光。",
    session_title: "旧港的钟声",
    changes: [{
      action: "new", type: "事件", title: "旧港钟声", facts: ["守门人声称黑戒会发光"],
      state_changes: [{ subject: "无眠黑戒", field: "状态", to: "发光", evidence: "守门人声称黑戒会发光", evidence_match: { quality: "exact", score: 1 } }],
      classification_audit: { requested: "high", applied: "medium", changed: true, reason: "旧审核卡" },
      evidence_match: { quality: "exact", score: 1 }, review_level: "attention",
      attention_reasons: ["用户复核"], classification_overridden: true, future_display_hint: "仅用于展示",
    }],
  };
  const prepared = await mcpCall(worker, env, "tools/call", { name: "review_story_update", arguments: base });
  assert.equal(prepared.isError, undefined);
  const review = prepared.structuredContent.review.changes[0];
  assert.equal(review.certainty, "disputed");
  assert.equal(review.review_level, "attention");
  const payload = prepared.structuredContent.commit_payload;
  assert.equal(prepared._meta?.commit_payload, undefined);
  assert.equal("classification_audit" in payload.changes[0], false);
  assert.equal("future_display_hint" in payload.changes[0], false);
  assert.equal("evidence_match" in payload.changes[0].state_changes[0], false);
  const committed = await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: payload });
  assert.equal(committed.isError, undefined);
  const library = await readRowLibrary(env);
  assert.equal(library.worlds[0].stateEvents.length, 0);
  assert.doesNotMatch(env.DB.row.library_json, /classification_audit|evidence_match|future_display_hint/);
});

test("commits a reviewed story update once and makes it searchable", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const args = {
    mutation_id: "test-mutation-001",
    world_id: "world-mistport",
    source_name: "自动化测试",
    raw_text: "旁白：艾拉拉抵达旧海关，并确认第三把钥匙暂时由无名酒馆老板保管。",
    session_title: "旧海关的新线索",
    session_summary: "艾拉拉确认了第三把钥匙的保管人。",
    current_scene: "雾港下城的旧海关门前",
    open_threads: ["前往无名酒馆取得第三把钥匙"],
    changes: [{
      action: "update",
      type: "任务",
      title: "旧海关的第三把钥匙",
      subtitle: "进行中 · 已确认保管人",
      facts: ["艾拉拉声称第三把钥匙暂时由无名酒馆老板保管。"],
      evidence: "艾拉拉确认第三把钥匙暂时由无名酒馆老板保管",
      confidence: "high",
      target_title: "旧海关的第三把钥匙",
    }],
  };

  const first = await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: args });
  assert.equal(first.structuredContent.success, true);
  assert.equal(first.structuredContent.already_committed, false);
  assert.equal(first.structuredContent.change_count, 1);
  assert.equal(first.structuredContent.verified, true);

  const second = await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: args });
  assert.equal(second.structuredContent.already_committed, true);
  assert.equal(second.structuredContent.revision, first.structuredContent.revision);

  const reusedWithDifferentContent = await mcpCall(worker, env, "tools/call", {
    name: "commit_story_update",
    arguments: { ...args, session_summary: "同一 mutation_id 的不同内容不应被接受。" },
  });
  assert.equal(reusedWithDifferentContent.isError, true);
  assert.match(reusedWithDifferentContent.content[0].text, /mutation_id/);

  const searched = await mcpCall(worker, env, "tools/call", { name: "search", arguments: { world_id:"world-mistport", query: "第三把钥匙" } });
  const searchPayload = JSON.parse(searched.content[0].text);
  assert.ok(searchPayload.results.some((result) => result.title.includes("第三把钥匙")));
});

test("prioritizes uncertain changes and safely rebases parallel review cards", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const staleDraft = {
    mutation_id: "test-stale-card-001",
    world_id: "world-mistport",
    source_name: "旧客户端测试",
    raw_text: "旁白：旧海关的门重新关闭。守门人说钥匙可能仍在酒馆，但此事没有得到旁白确认。",
    session_title: "旧海关再次关闭",
    session_summary: "旧海关关闭，并出现一条未确认的钥匙传闻。",
    current_scene: "旧海关门前",
    open_threads: ["核实钥匙是否仍在酒馆"],
    changes: [{
      action: "new",
      type: "事件",
      title: "旧海关关闭",
      subtitle: "门重新关闭",
      facts: ["旧海关的门重新关闭。"],
      evidence: "旧海关的门重新关闭",
      confidence: "high",
      target_title: "",
      tier: "medium",
      memory_kind: "event",
      certainty: "disputed",
      classification_reason: "这是已经发生的普通场景事件，但钥匙相关信息仍未得到旁白确认。",
      known_by: ["守门人"],
      applies_to: ["旧海关"],
    }],
  };

  const prepared = await mcpCall(worker, env, "tools/call", { name: "review_story_update", arguments: staleDraft });
  const review = prepared.structuredContent.review;
  assert.equal(review.expected_revision, 0);
  assert.ok(review.base_checkpoint_id);
  assert.equal(review.changes[0].tier, "low");
  assert.equal(review.changes[0].memory_kind, "event");
  assert.equal(review.changes[0].certainty, "disputed");
  assert.equal(review.changes[0].review_level, "attention");
  assert.ok(review.changes[0].attention_reasons.includes("真实性仍有争议"));
  assert.equal(review.impact.attention_count, 1);
  assert.equal(review.impact.safe_count, 0);

  const intervening = {
    ...staleDraft,
    mutation_id: "test-stale-card-002",
    session_title: "另一轮先写入",
    session_summary: "另一轮在审核卡之前写入。",
  };
  const changed = await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: intervening });
  assert.equal(changed.structuredContent.verified, true);

  const staleCommit = await mcpCall(worker, env, "tools/call", {
    name: "commit_story_update",
    arguments: { ...staleDraft, expected_revision: review.expected_revision, base_checkpoint_id: review.base_checkpoint_id, changes: review.changes },
  });
  assert.equal(staleCommit.isError, undefined);
  assert.equal(staleCommit.structuredContent.auto_rebased, true);
  assert.match(staleCommit.content[0].text, /安全合并/);
});

test("rejects parallel cards that move the same state to different outcomes", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const change = (to) => ({
    action: "update", type: "角色", title: "艾拉拉·雾港", subtitle: "", facts: [`艾拉拉前往${to}。`], evidence: `艾拉拉前往${to}`,
    confidence: "high", target_title: "艾拉拉·雾港", tier: "medium", memory_kind: "state", certainty: "confirmed",
    classification_reason: "这是旁白确认的当前地点变化，会被后续位置替代。", known_by: [], applies_to: ["艾拉拉·雾港"],
    state_changes: [{ subject: "艾拉拉·雾港", field: "位置", to, evidence: `艾拉拉前往${to}` }],
  });
  const draft = (mutation_id, to) => ({
    mutation_id, world_id: "world-mistport", source_name: "并行状态测试", raw_text: `旁白：艾拉拉前往${to}，这是一次用于并行冲突检测的明确位置变化。`,
    session_title: `前往${to}`, session_summary: `艾拉拉前往${to}。`, current_scene: "雾港下城", open_threads: [], changes: [change(to)],
  });
  const firstDraft = draft("parallel-state-one", "酒馆");
  const secondDraft = draft("parallel-state-two", "码头");
  const firstReview = (await mcpCall(worker, env, "tools/call", { name: "review_story_update", arguments: firstDraft })).structuredContent.review;
  const secondReview = (await mcpCall(worker, env, "tools/call", { name: "review_story_update", arguments: secondDraft })).structuredContent.review;
  const first = await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: { ...firstDraft, expected_revision: firstReview.expected_revision, base_checkpoint_id: firstReview.base_checkpoint_id } });
  assert.equal(first.isError, undefined);
  const second = await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: { ...secondDraft, expected_revision: secondReview.expected_revision, base_checkpoint_id: secondReview.base_checkpoint_id } });
  assert.equal(second.isError, true);
  assert.match(second.content[0].text, /不能安全自动重放/);
});

test("persists hidden review-card overrides and exposes impact preview", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const draft = {
    mutation_id: "test-review-edit-001",
    world_id: "world-mistport",
    source_name: "审核卡编辑测试",
    raw_text: "旁白：雾港下城的蓝色鲸油街灯今夜全部熄灭，守夜人声称是深潮教团所为。",
    session_title: "下城街灯熄灭",
    session_summary: "下城街灯熄灭，原因尚未证实。",
    current_scene: "雾港下城",
    open_threads: ["核实街灯熄灭的原因"],
    changes: [{
      action: "update",
      type: "地点",
      title: "雾港下城",
      subtitle: "今夜陷入黑暗",
      facts: ["雾港下城的蓝色鲸油街灯全部熄灭。"],
      evidence: "雾港下城的蓝色鲸油街灯今夜全部熄灭",
      confidence: "high",
      target_title: "雾港下城",
      tier: "high",
      memory_kind: "fixed",
      certainty: "confirmed",
      classification_reason: "这会改变核心地点的长期可用状态，需要在后续相关场景中优先读取。",
      known_by: [],
      applies_to: ["雾港下城"],
    }],
  };

  const prepared = await mcpCall(worker, env, "tools/call", { name: "review_story_update", arguments: draft });
  const review = prepared.structuredContent.review;
  assert.equal(review.changes[0].tier, "medium");
  assert.equal(review.changes[0].classification_audit.requested, "high");
  assert.equal(review.changes[0].classification_audit.applied, "medium");
  assert.equal(review.changes[0].classification_audit.changed, true);
  assert.equal(review.changes[0].review_level, "safe");
  assert.equal(review.impact.update_count, 1);
  assert.equal(review.impact.safe_count, 1);

  const editedChanges = review.changes.map((change) => ({
    ...change,
    tier: "low",
    memory_kind: "event",
    certainty: "claim",
  }));
  const committed = await mcpCall(worker, env, "tools/call", {
    name: "commit_story_update",
    arguments: { ...prepared.structuredContent.commit_payload, changes: editedChanges },
  });
  assert.equal(committed.structuredContent.verified, true);
  assert.doesNotMatch(env.DB.row.library_json, /classification_audit|evidence_match|review_level|attention_reasons/);

  const fetched = await mcpCall(worker, env, "tools/call", {
    name: "fetch",
    arguments: { id: "entry:world-mistport:entry-mistport" },
  });
  const item = JSON.parse(fetched.content[0].text);
  assert.equal(item.metadata.tier, "low");
  assert.match(item.text, /记忆性质：event/);
  assert.match(item.text, /【角色声称】雾港下城的蓝色鲸油街灯全部熄灭/);
});

test("tracks confirmed state, warns on claims, and isolates rewound world lines", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const worldId = "world-mistport";
  const before = await mcpCall(worker, env, "tools/call", { name: "prepare_turn", arguments: { include_player_preview: true, world_id: worldId, player_action: "艾拉拉查看黑戒" } });
  assert.equal(before.structuredContent.authoritative_head.current_scene, "雾港下城，第一次涨潮钟刚刚响过。");
  assert.match(before.structuredContent.rule_prompt.text, /角色不能读心/);

  const firstArgs = {
    mutation_id: "test-branch-state-001",
    world_id: worldId,
    source_name: "自动化测试",
    raw_text: "旁白：玩家在无名酒馆把无眠黑戒交给艾拉拉。洛恩说国王已经死了，但旁白没有确认。",
    session_title: "黑戒交付与传闻",
    session_summary: "黑戒由艾拉拉持有；洛恩提出未经证实的国王死讯。",
    current_scene: "无名酒馆门口",
    open_threads: ["调查国王的真实状态"],
    changes: [
      {
        action: "update", type: "物品", title: "无眠黑戒", target_title: "无眠黑戒",
        subtitle: "艾拉拉暂时持有", facts: ["玩家把无眠黑戒交给艾拉拉。"],
        evidence: "玩家在无名酒馆把无眠黑戒交给艾拉拉", confidence: "high",
        certainty: "confirmed", memory_kind: "state", tier: "high",
        classification_reason: "这是旁白确认且会影响后续行动的当前持有状态。",
        known_by: ["玩家", "艾拉拉"], applies_to: ["无眠黑戒"],
        state_changes: [{ subject: "无眠黑戒", field: "持有者", from: "玩家", to: "艾拉拉", evidence: "玩家在无名酒馆把无眠黑戒交给艾拉拉" }],
      },
      {
        action: "new", type: "事件", title: "国王死亡传闻", target_title: "",
        subtitle: "洛恩的未经证实说法", facts: ["洛恩说国王已经死了。"],
        evidence: "洛恩说国王已经死了", confidence: "low", certainty: "claim", known_by: ["洛恩"],
        tier: "medium", memory_kind: "event",
        classification_reason: "这是可能影响剧情的角色声称，但没有得到旁白确认。",
        applies_to: ["国王"],
        state_changes: [{ subject: "国王", field: "生死", to: "死亡", evidence: "洛恩说国王已经死了" }],
      },
    ],
  };
  const review = await mcpCall(worker, env, "tools/call", { name: "review_story_update", arguments: firstArgs });
  assert.ok(review.structuredContent.review.warnings.some((warning) => warning.kind === "certainty"));
  const committed = await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: firstArgs });
  assert.equal(committed.structuredContent.success, true);
  const after = await mcpCall(worker, env, "tools/call", { name: "prepare_turn", arguments: { include_player_preview: true, world_id: worldId, player_action: "继续调查" } });
  assert.equal(after.structuredContent.state.find((state) => state.subject === "无眠黑戒")?.to, "艾拉拉");
  assert.equal(after.structuredContent.state.some((state) => state.subject === "国王"), false);
  const claimSearch = await mcpCall(worker, env, "tools/call", { name: "search", arguments: { world_id:"world-mistport", query: "国王死亡传闻" } });
  const claimId = JSON.parse(claimSearch.content[0].text).results.find((item) => item.title.includes("国王死亡传闻"))?.id;
  assert.ok(claimId);
  const claim = await mcpCall(worker, env, "tools/call", { name: "fetch", arguments: { id: claimId } });
  assert.match(JSON.parse(claim.content[0].text).text, /确定程度：claim/);
  const ring = await mcpCall(worker, env, "tools/call", { name: "fetch", arguments: { id: "entry:world-mistport:entry-ring" } });
  assert.match(JSON.parse(ring.content[0].text).text, /【已确认】玩家把无眠黑戒交给艾拉拉/);

  const badTurn = await mcpCall(worker, env, "tools/call", {
    name: "validate_turn", arguments: {
      world_id: worldId, proposed_text: "玩家仍然拥有无眠黑戒。",
      state_changes: [{ subject: "无眠黑戒", field: "持有者", from: "玩家", to: "洛恩", evidence: "玩家仍然拥有无眠黑戒" }],
    },
  });
  assert.ok(badTurn.structuredContent.warnings.some((warning) => warning.kind === "state"));

  const branchList = await mcpCall(worker, env, "tools/call", { name: "list_branches", arguments: { world_id: worldId } });
  const mainId = branchList.structuredContent.active_branch_id;
  const mainSessionId = "session-test-branch-state-001";
  const forked = await mcpCall(worker, env, "tools/call", { name: "create_branch", arguments: { world_id: worldId, name: "黑戒的另一条路" } });
  const alternateId = forked.structuredContent.branch_id;
  assert.notEqual(alternateId, mainId);
  const secondArgs = {
    ...firstArgs, mutation_id: "test-branch-state-002", branch_id: alternateId,
    raw_text: "旁白：艾拉拉把无眠黑戒交给洛恩，洛恩把它放进衣袋。",
    session_title: "另一条路上的交付", session_summary: "洛恩持有黑戒。", current_scene: "洛恩的小屋", open_threads: [],
    changes: [{
      action: "update", type: "物品", title: "无眠黑戒", target_title: "无眠黑戒",
      subtitle: "洛恩暂时持有", facts: ["艾拉拉把无眠黑戒交给洛恩。"],
      evidence: "艾拉拉把无眠黑戒交给洛恩", confidence: "high", certainty: "confirmed",
      state_changes: [{ subject: "无眠黑戒", field: "持有者", from: "艾拉拉", to: "洛恩", evidence: "艾拉拉把无眠黑戒交给洛恩" }],
    }],
  };
  await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: secondArgs });
  const alternate = await mcpCall(worker, env, "tools/call", { name: "prepare_turn", arguments: { include_player_preview: true, world_id: worldId, player_action: "找洛恩" } });
  assert.equal(alternate.structuredContent.state.find((state) => state.subject === "无眠黑戒")?.to, "洛恩");

  await mcpCall(worker, env, "tools/call", { name: "switch_branch", arguments: { world_id: worldId, branch_id: mainId } });
  const staleAlternateCard = await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: secondArgs });
  assert.equal(staleAlternateCard.isError, true);
  const main = await mcpCall(worker, env, "tools/call", { name: "prepare_turn", arguments: { include_player_preview: true, world_id: worldId, player_action: "找艾拉拉" } });
  assert.equal(main.structuredContent.state.find((state) => state.subject === "无眠黑戒")?.to, "艾拉拉");
  assert.doesNotMatch(main.structuredContent.text, /另一条路上的交付/);
  const hiddenAlternate = await mcpCall(worker, env, "tools/call", { name: "fetch", arguments: { id: "session:world-mistport:session-test-branch-state-002" } });
  assert.equal(hiddenAlternate.isError, true);

  await mcpCall(worker, env, "tools/call", { name: "rewind_branch", arguments: { world_id: worldId } });
  const replayRewoundCard = await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: firstArgs });
  assert.equal(replayRewoundCard.isError, true);
  const rewound = await mcpCall(worker, env, "tools/call", { name: "prepare_turn", arguments: { include_player_preview: true, world_id: worldId, player_action: "继续" } });
  assert.equal(rewound.structuredContent.state.some((state) => state.subject === "无眠黑戒"), false);
  assert.doesNotMatch(rewound.structuredContent.text, /黑戒由艾拉拉持有/);
  const hiddenMain = await mcpCall(worker, env, "tools/call", { name: "fetch", arguments: { id: `session:world-mistport:${mainSessionId}` } });
  assert.equal(hiddenMain.isError, true);
  await mcpCall(worker, env, "tools/call", { name: "switch_branch", arguments: { world_id: worldId, branch_id: alternateId } });
  const alternateRestored = await mcpCall(worker, env, "tools/call", { name: "prepare_turn", arguments: { include_player_preview: true, world_id: worldId, player_action: "找洛恩" } });
  assert.equal(alternateRestored.structuredContent.state.find((state) => state.subject === "无眠黑戒")?.to, "洛恩");
});

test("server audits priority twice instead of trusting all-high model output", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const draft = {
    mutation_id: "priority-audit-v17",
    world_id: "world-mistport",
    source_name: "优先级审核测试",
    raw_text: "旁白：码头今天换了新旗帜。艾拉拉随后去了酒馆。世界规则规定任何场景都不得让角色无缘无故读心。",
    session_title: "码头换旗",
    session_summary: "码头换旗，艾拉拉去了酒馆，并补充一条全局叙事规则。",
    current_scene: "码头",
    open_threads: [],
    changes: [
      { action: "new", type: "其他", title: "码头新旗帜", target_title: "", subtitle: "今日装饰", facts: ["码头今天换了新旗帜。"], evidence: "码头今天换了新旗帜", confidence: "high", tier: "high", memory_kind: "fixed", certainty: "confirmed", classification_reason: "模型把普通场景细节误判成高优先级。", known_by: [], applies_to: ["码头"] },
      { action: "new", type: "事件", title: "艾拉拉去了酒馆", target_title: "", subtitle: "一次普通移动", facts: ["艾拉拉随后去了酒馆。"], evidence: "艾拉拉随后去了酒馆", confidence: "high", tier: "high", memory_kind: "event", certainty: "confirmed", classification_reason: "模型把历史事件误判成高优先级。", known_by: [], applies_to: ["艾拉拉"] },
      { action: "new", type: "规则", title: "角色不得凭空读心", target_title: "", subtitle: "全局叙事规则", facts: ["任何场景都不得让角色无缘无故读心。"], evidence: "任何场景都不得让角色无缘无故读心", confidence: "high", tier: "medium", memory_kind: "fixed", certainty: "confirmed", classification_reason: "这是任何场景都必须遵守的叙事规则。", known_by: [], applies_to: [] },
    ],
  };
  const prepared = await mcpCall(worker, env, "tools/call", { name: "review_story_update", arguments: draft });
  assert.deepEqual(prepared.structuredContent.review.changes.map((change) => change.tier), ["medium", "medium", "high"]);
  assert.deepEqual(prepared.structuredContent.review.changes.map((change) => change.classification_audit.changed), [true, true, true]);

  // Bypass the review payload and submit the model's original all-high values. Commit must audit again.
  const committed = await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: draft });
  assert.equal(committed.structuredContent.verified, true);
  const searched = await mcpCall(worker, env, "tools/call", { name: "search", arguments: { world_id:"world-mistport", query: "码头新旗帜" } });
  const id = JSON.parse(searched.content[0].text).results.find((item) => item.title.includes("码头新旗帜")).id;
  const fetched = await mcpCall(worker, env, "tools/call", { name: "fetch", arguments: { id } });
  assert.equal(JSON.parse(fetched.content[0].text).metadata.tier, "medium");
});

test("search recalls raw story terms, fuzzy evidence passes, and states bind to entity ids", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const draft = {
    mutation_id: "recall-state-v17",
    world_id: "world-mistport",
    source_name: "检索与状态测试",
    raw_text: "旁白：东海道使团取得夜航许可。玩家抱怨：这才俩月？无眠黑戒随后由洛恩保管。",
    session_title: "东海道夜航",
    session_summary: "使团取得许可，黑戒交由洛恩。",
    current_scene: "东海道码头",
    open_threads: [],
    changes: [{
      action: "update", type: "物品", title: "无眠黑戒", target_title: "无眠黑戒", subtitle: "洛恩保管", facts: ["无眠黑戒由洛恩保管。"],
      evidence: "用户明确认为当前节奏偏慢，‘这才俩月？’，随后黑戒由洛恩保管", confidence: "high", tier: "high", memory_kind: "state", certainty: "confirmed",
      classification_reason: "这是旁白确认的当前持有状态。", known_by: ["洛恩"], applies_to: ["无眠黑戒"],
      state_changes: [{ subject: "无眠黑戒", field: "持有者", to: "洛恩", evidence: "无眠黑戒随后由洛恩保管" }],
    }],
  };
  const prepared = await mcpCall(worker, env, "tools/call", { name: "review_story_update", arguments: draft });
  assert.equal(prepared.structuredContent.review.changes[0].evidence_match.quality, "approximate");
  assert.equal(prepared.structuredContent.review.warnings.some((warning) => warning.kind === "evidence"), false);
  await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: draft });

  const search = await mcpCall(worker, env, "tools/call", { name: "search", arguments: { world_id:"world-mistport", query: "东海道 夜航许可 不存在词" } });
  const searchPayload = JSON.parse(search.content[0].text);
  assert.ok(searchPayload.results.some((item) => item.kind === "session" && item.matched_terms.includes("夜航许可")));
  const health = await mcpCall(worker, env, "tools/call", { name: "inspect_world_health", arguments: { world_id: "world-mistport" } });
  assert.equal(health.structuredContent.issues.some((issue) => issue.code === "orphan_state" && issue.message.includes("无眠黑戒")), false);
  const turn = await mcpCall(worker, env, "tools/call", { name: "prepare_turn", arguments: { include_player_preview: true, world_id: "world-mistport", player_action: "找洛恩拿黑戒" } });
  assert.equal(turn.structuredContent.state.find((state) => state.subject === "无眠黑戒")?.subjectId, "entry-ring");
  assert.ok(turn.structuredContent.state.length <= 30);
  assert.ok(turn.structuredContent.context_manifest);
});

test("deleting a world persists a tombstone and stale local copies cannot recreate it", async () => {
  const bundled = await build({ entryPoints: [new URL("../lib/worldbook.ts", import.meta.url).pathname], bundle: true, platform: "node", format: "esm", write: false });
  const { deleteWorldFromLibrary, mergeLibraries, normalizeLibrary } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const extra = { id: "world-delete-test", name: "待删除的测试世界", genre: "测试", premise: "仅用于测试", entries: [] };
  const original = {
    version: 1, activeWorldId: extra.id,
    worlds: [extra, { id: "world-keep-test", name: "保留的世界", genre: "测试", premise: "应当保留", entries: [] }],
    sessions: [{ id: "session-delete-test", worldId: extra.id, title: "测试", sourceName: "测试", rawText: "原文", summary: "摘要", currentScene: "", openThreads: [], changeCount: 0, createdAt: "2026-01-01" }],
  };
  const deleted = deleteWorldFromLibrary(original, extra.id);
  assert.deepEqual(deleted.deletedWorldIds, [extra.id]);
  assert.equal(deleted.activeWorldId, "world-keep-test");
  assert.equal(deleted.sessions.some((session) => session.worldId === extra.id), false);
  assert.equal(mergeLibraries(original, deleted).worlds.some((world) => world.id === extra.id), false);
  assert.equal(mergeLibraries(deleted, original).worlds.some((world) => world.id === extra.id), false);
  assert.equal(normalizeLibrary({ ...deleted, worlds: original.worlds })?.worlds.some((world) => world.id === extra.id), false);
  assert.throws(() => deleteWorldFromLibrary(deleted, "world-keep-test"), /至少需要保留/);
});

test("v36 batch reads bound aggregate output, preserve offsets and tolerate missing references", async () => {
  const worker = await loadWorker();
  const env = makeEnv();
  const call = async (name, args) => JSON.parse((await mcpCall(worker, env, "tools/call", { name, arguments: args })).content[0].text);
  const id = "entry:world-mistport:entry-elara";
  const single = await call("fetch", { id });
  const batch = await call("fetch_many", { requests: [{ id: "entry:world-mistport:missing" }, { id, offset_chars: 10 }, { id }], total_chars: 1000 });
  assert.equal(batch.results[0].status, "not_found");
  assert.equal(batch.results[1].item.text, single.text.slice(10, 1010));
  assert.ok(batch.returned_chars <= 1000);
  assert.equal(batch.returned_chars, batch.results.reduce((n, row) => n + (row.item?.text.length ?? 0), 0));
  assert.equal(env.DB.row, null);
  const invalid = await mcpCall(worker, env, "tools/call", { name: "fetch_many", arguments: { requests: Array.from({ length: 13 }, () => ({ id })) } });
  assert.equal(invalid.isError, true);
});

test("v36 changes paginate snapshots and reject switched, expired or rewound ancestry", async () => {
  const bundled = await build({ stdin: { contents: 'export {inspectWorldChanges} from "./lib/world-changes"; export {fetchMany} from "./lib/batch-read"; export {cloneDefaultLibrary,ensureWorldBranches} from "./lib/worldbook";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const { inspectWorldChanges, fetchMany, cloneDefaultLibrary, ensureWorldBranches } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library = cloneDefaultLibrary();
  const world = ensureWorldBranches(library.worlds[0], library.sessions);
  library.worlds[0] = world;
  const branch = world.branches[0];
  const root = branch.checkpoints[0];
  const next = structuredClone(root);
  next.id = "next"; next.parentId = root.id;
  const removed = next.entries.pop();
  next.entries[0].content = "改动后的事实".repeat(2000);
  next.entries.push({ ...structuredClone(next.entries[0]), id: "added", title: "新暗档", visibility: "gm_only" });
  next.currentScene = "新场景";
  branch.checkpoints.push(next); branch.headId = next.id; world.entries = structuredClone(next.entries);
  const frozen = JSON.stringify(library);
  const page = inspectWorldChanges(library, world.id, branch.id, root.id, 0, 2);
  assert.deepEqual(page.changes.map((row) => row.change), ["updated", "added"]);
  assert.equal(page.next_offset, 2);
  assert.equal(page.requires_refresh, true);
  assert.ok(page.changed_sections.includes("currentScene"));
  const last = inspectWorldChanges(library, world.id, branch.id, root.id, 2, 2);
  assert.equal(last.changes[0].id, `entry:${world.id}:${removed.id}`);
  assert.equal(last.changes[0].change, "removed");
  assert.equal(last.next_offset, null);
  assert.equal(inspectWorldChanges(library, world.id, branch.id, next.id).total_changes, 0);
  assert.equal(inspectWorldChanges(library, world.id, "other", root.id).requires_refresh, true);
  assert.equal(inspectWorldChanges(library, world.id, branch.id, "expired").requires_refresh, true);
  const id = `entry:${world.id}:${next.entries[0].id}`;
  const batch = await fetchMany(library, [{ id }, { id }], "https://example.com", 2000, 1000);
  assert.equal(batch.results[0].item.metadata.next_offset, 1000);
  assert.equal(batch.results[1].status, "deferred");
  assert.equal(batch.returned_chars, 1000);
  assert.equal(JSON.stringify(library), frozen);
  branch.headId = root.id; world.entries = structuredClone(root.entries);
  assert.equal(inspectWorldChanges(library, world.id, branch.id, next.id).requires_refresh, true);
});

test("v37 automatically completes multi-page core documents without hiding encoded-source gaps", async () => {
  const bundled = await build({ stdin: { contents: 'export {prepareAutomaticContext} from "./lib/automatic-context"; export {cloneDefaultLibrary} from "./lib/worldbook";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const { prepareAutomaticContext, cloneDefaultLibrary } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library = cloneDefaultLibrary(), world = library.worlds[0];
  world.protagonistId = "entry-elara";
  const rule = world.entries.find((entry) => entry.type === "规则");
  rule.type = "其他";
  rule.tags = ["核心"];
  rule.content = "长规则正文。".repeat(1000) + "最后约束：玩家保留行动决定权。";
  const full = prepareAutomaticContext(library, world.id, "继续", 6000, "https://example.com");
  assert.ok(full.automatic_read.completed_ids.includes(`entry:${world.id}:${rule.id}`));
  assert.ok(full.automatic_read.continued_pages > 0);
  assert.match(full.text, /最后约束：玩家保留行动决定权/);
  assert.equal(full.automatic_read.ready_for_play, true);
  rule.content = "A".repeat(600) + "后续正文。".repeat(1000);
  const sealed = prepareAutomaticContext(library, world.id, "继续", 6000, "https://example.com");
  assert.equal(sealed.automatic_read.ready_for_play, false);
  assert.ok(!sealed.automatic_read.completed_ids.includes(`entry:${world.id}:${rule.id}`));
  assert.ok(sealed.context_manifest.read_before_play.some((item) => item.reason.includes("编码封存块")));
  assert.equal(sealed.read_workflow.status, "blocked");
  assert.deepEqual(sealed.read_workflow.next_calls, []);
  assert.ok(sealed.read_workflow.blocked_reference_ids.includes(`entry:${world.id}:${rule.id}`));
  assert.doesNotMatch(sealed.text, /A{512}/);
  rule.content = "A".repeat(600);
  const shortSealed = prepareAutomaticContext(library, world.id, "继续", 6000, "https://example.com");
  assert.equal(shortSealed.read_workflow.status, "blocked", "a fully removed short archive must not look like a complete readable card");
  assert.equal(shortSealed.automatic_read.ready_for_play, false);
});

test("v37 reads only missing relevant agendas and keeps them out of player preview", async () => {
  const bundled = await build({ stdin: { contents: 'export {prepareAutomaticContext} from "./lib/automatic-context"; export {compileRuntimeContext} from "./lib/runtime-compiler"; export {cloneDefaultLibrary,ensureWorldBranches} from "./lib/worldbook";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const { prepareAutomaticContext, compileRuntimeContext, cloneDefaultLibrary, ensureWorldBranches } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library = cloneDefaultLibrary();
  const world = ensureWorldBranches(library.worlds[0], library.sessions);
  library.worlds[0] = world;
  world.protagonistId = "entry-elara";
  const head = world.branches[0].checkpoints[0];
  head.currentScene = "当前场景。".repeat(800);
  const agenda = { id: "relevant", actor: "测试势力", objective: "秘密行动。".repeat(800) + "独占暗档结尾", resources: [], obstacles: [], knownBy: ["测试势力"], progress: 1, status: "active", visibility: "gm_only", updatedAt: "2026-10-02" };
  head.agendas = [agenda, { ...agenda, id: "unrelated", actor: "遥远陌生组织", objective: "不相关暗档不应补读" }];
  world.agendas = head.agendas;
  const before = JSON.stringify(library);
  const raw = compileRuntimeContext(library, world.id, "调查测试势力", 6000);
  assert.deepEqual(raw.context_manifest.missing_plan_ids, ["relevant"]);
  const full = prepareAutomaticContext(library, world.id, "调查测试势力", 6000, "https://example.com");
  assert.deepEqual(full.automatic_read.completed_agenda_ids, ["relevant"]);
  assert.equal(full.context_manifest.missing_plan_context, false);
  assert.match(full.text, /独占暗档结尾/);
  assert.doesNotMatch(full.text, /不相关暗档不应补读/);
  assert.doesNotMatch(full.player_text, /独占暗档结尾/);
  assert.equal(JSON.stringify(library), before);
  agenda.objective = "巨大计划。".repeat(4000);
  const large = prepareAutomaticContext(library, world.id, "调查测试势力", 6000, "https://example.com");
  assert.equal(large.context_manifest.missing_plan_context, true);
  assert.equal(large.automatic_read.ready_for_play, false);
  assert.deepEqual(large.automatic_read.completed_agenda_ids, []);
  assert.ok(large.context_manifest.read_before_play.some((item) => item.tool === "list_world_agendas"));
});

test("v38 resume resolves registered names without guessing between worlds", async () => {
  const bundled = await build({ stdin: { contents: 'export {selectResumeWorld} from "./lib/resume-world"; export {cloneDefaultLibrary} from "./lib/worldbook";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const { selectResumeWorld, cloneDefaultLibrary } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library = cloneDefaultLibrary(), world = library.worlds[0];
  world.protagonistId = "entry-elara";
  world.entries.find((entry) => entry.id === world.protagonistId).aliases = ["小艾"];
  const before = JSON.stringify(library);
  assert.equal(selectResumeWorld(library, "继续小艾").world.world_id, world.id);
  assert.equal(selectResumeWorld(library, "没登记的外号").status, "not_found");
  assert.equal(JSON.stringify(library), before);
  const other = structuredClone(world); other.id = "other"; other.name = "雾港外传";
  library.worlds.push(other);
  assert.equal(selectResumeWorld(library, "小艾").status, "needs_choice");
  assert.equal(selectResumeWorld(library, "").status, "needs_choice");
  assert.equal(selectResumeWorld(library, "", other.id).world.world_id, other.id);
  library.deletedWorldIds = [other.id];
  assert.equal(selectResumeWorld(library, "小艾").world.world_id, world.id);
  const worker = await loadWorker(), env = makeEnv();
  const result = await mcpCall(worker, env, "tools/call", { name: "resume_world", arguments: { query: "雾港纪事" } });
  assert.equal(result.structuredContent.world.world_id, "world-mistport");
  assert.ok(result.structuredContent.authoritative_head.checkpoint_id);
  assert.ok(result.structuredContent.automatic_read);
  assert.ok(result.structuredContent.story_reminders);
  assert.equal(result.structuredContent.player_text, undefined);
  assert.equal(env.DB.row, null);
});

test("v38 preserves unresolved threads, returns current handoff on retries and restores notes on rewind", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const world_id = "world-mistport";
  const initial = (await call("prepare_turn", { world_id })).structuredContent;
  const text = initial.open_threads[0];
  const draft = { world_id, mutation_id: "continuity-first-001", raw_text: "约定：" + text, session_title: "记录约定", current_scene: "旧海关", thread_notes: [{ text, tags: ["旧海关"], related_entity_ids: ["entry-elara"], visibility: "gm_only", known_by: ["艾拉拉"], evidence: "约定：" + text, due_tick: 0, due_unit: "scene" }], changes: [] };
  const prepared = await call("review_story_update", draft);
  assert.deepEqual(prepared.structuredContent.commit_payload.open_threads, initial.open_threads);
  assert.equal(prepared.structuredContent.review.context_changed, true);
  const payload = prepared.structuredContent.commit_payload;
  const first = await call("commit_story_update", { ...payload, unselected_change_count: 2 });
  assert.equal(first.structuredContent.verified, true);
  assert.equal(first.structuredContent.handoff.unselected_change_count, 2);
  const firstHead = first.structuredContent.handoff.committed_checkpoint_id;
  const turn = (await call("prepare_turn", { world_id, player_action: "前往旧海关", include_player_preview: true })).structuredContent;
  const reminder = turn.story_reminders.items.find((row) => row.text === text);
  assert.equal(reminder.deadline_status, "due_or_overdue");
  assert.ok(reminder.matched_keywords.includes("旧海关"));
  assert.ok(!turn.player_text.includes(text));
  const secondDraft = await call("review_story_update", { world_id, mutation_id: "continuity-second-001", raw_text: "继续调查。", session_title: "继续调查", current_scene: "酒馆", changes: [] });
  assert.deepEqual(secondDraft.structuredContent.commit_payload.open_threads, initial.open_threads);
  const second = await call("commit_story_update", secondDraft.structuredContent.commit_payload);
  const retry = await call("commit_story_update", payload);
  assert.equal(retry.structuredContent.already_committed, true);
  assert.equal(retry.structuredContent.handoff.committed_checkpoint_id, firstHead);
  assert.equal(retry.structuredContent.handoff.current_checkpoint_id, second.structuredContent.handoff.current_checkpoint_id);
  assert.equal(retry.structuredContent.handoff.current_scene, "酒馆");
  const clearDraft = await call("review_story_update", { world_id, mutation_id: "continuity-clear-001", raw_text: "所有约定已经处理。", session_title: "收束", current_scene: "酒馆", open_threads: [], changes: [] });
  await call("commit_story_update", clearDraft.structuredContent.commit_payload);
  assert.equal((await call("prepare_turn", { world_id })).structuredContent.story_reminders.total_open, 0);
  await call("rewind_branch", { world_id });
  const restored = (await call("prepare_turn", { world_id })).structuredContent;
  assert.equal(restored.story_reminders.items.find((row) => row.text === text).visibility, "gm_only");
});

test("v38 conflicting thread annotations require re-review, and mismatched time units do not trigger deadlines", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const world_id = "world-mistport", text = "下周赴约";
  const draft = (id, tag) => ({ world_id, mutation_id: id, raw_text: "约定下周赴约。", session_title: "约定", current_scene: "码头", open_threads: [text], thread_notes: [{ text, tags: [tag], evidence: "约定下周赴约。", due_tick: 0, due_unit: "week" }], changes: [] });
  const a = await call("review_story_update", draft("parallel-note-a", "甲方"));
  const b = await call("review_story_update", draft("parallel-note-b", "乙方"));
  await call("commit_story_update", a.structuredContent.commit_payload);
  const conflict = await call("commit_story_update", b.structuredContent.commit_payload);
  assert.equal(conflict.isError, true);
  assert.match(conflict.content[0].text, /线索.*审核/);
  const turn = (await call("prepare_turn", { world_id })).structuredContent;
  assert.equal(turn.story_reminders.items[0].deadline_status, "unit_mismatch");
  const invalid = await call("review_story_update", { ...draft("invalid-note-001", "码头"), thread_notes: [{ text, evidence: "约定", related_entity_ids: ["another-world-entity"] }] });
  assert.equal(invalid.isError, true);
});

test("v39 commit status is read-only and distinguishes current, rewound and missing records", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const world_id = "world-mistport", mutation_id = "status-story-001";
  assert.equal((await call("inspect_commit_status", { world_id, mutation_id })).structuredContent.status, "not_found");
  assert.equal(env.DB.row, null);
  const prepared = await call("review_story_update", { world_id, mutation_id, raw_text: "抵达码头。", session_title: "码头", current_scene: "码头", changes: [] });
  await call("commit_story_update", prepared.structuredContent.commit_payload);
  const before = JSON.stringify(await readRowLibrary(env));
  assert.equal((await call("inspect_commit_status", { world_id, mutation_id })).structuredContent.status, "committed_current");
  assert.equal(JSON.stringify(await readRowLibrary(env)), before);
  await call("rewind_branch", { world_id });
  assert.equal((await call("inspect_commit_status", { world_id, mutation_id })).structuredContent.status, "recorded_elsewhere");
  assert.equal((await call("inspect_commit_status", { world_id: "deleted-world", mutation_id })).structuredContent.status, "world_missing");
  const advance_id = "status-advance-001";
  const advance = await call("prepare_world_advance", { world_id, advance_id, ticks: 1, unit: "scene", label: "下一幕", outcomes: [] });
  await call("commit_world_advance", advance.structuredContent.commit_payload);
  assert.equal((await call("inspect_commit_status", { world_id, mutation_id: advance_id, kind: "advance" })).structuredContent.status, "committed_current");
  await call("rewind_branch", { world_id });
  assert.equal((await call("inspect_commit_status", { world_id, mutation_id: advance_id, kind: "advance" })).structuredContent.status, "recorded_elsewhere");
});

test("v39 story-card timeout checks storage and retries the exact first payload", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const resource = await mcpCall(worker, env, "resources/read", { uri: `ui://${LEGACY_NAMESPACE}/story-review-v57.html` });
  const handler = resource.contents[0].text.match(/commit\.addEventListener\("click", async function \(\) \{[\s\S]*?\n      \}\);/)[0];
  const transport = resource.contents[0].text.match(/function callWidgetTool\([\s\S]*?\n\}/)[0];
  async function exercise(found) {
    let callback;
    const writes = [];
    const state = { busy:false,complete:false,attempt:null,selected:new Set([0]),review:{changes:[{title:"原始事实"}]},commitPayload:{world_id:"world-mistport",mutation_id:"widget-retry-001",changes:[{title:"原始事实"}]} };
    const node = {querySelectorAll:()=>[],setAttribute(){}};
    const commit = {addEventListener:(_, fn)=>callback=fn};
    const ctx = {state,commit,changes:node,warnings:node,status:{},document:{querySelector:()=>node,getElementById:()=>node},setText:(n,t)=>{n.textContent=t;},commitChange:(base)=>({...base}),updateSelection(){},bridgeRequest:async(method,{name,arguments:args})=>{
      if(name==="inspect_commit_status")return {structuredContent:{status:found?"committed_current":"not_found"}};
      writes.push(JSON.parse(JSON.stringify(args)));
      if(writes.length===1)throw new Error("网络回执丢失");
      return {structuredContent:{verified:true}};
    }};
    runInNewContext(transport + "\n" + handler,ctx);
    await callback();
    if(found){assert.equal(state.complete,true);await callback();assert.equal(writes.length,1);}
    else {assert.equal(state.complete,false);state.commitPayload.changes[0].title="不能改变已提交内容";await callback();assert.deepEqual(writes[0],writes[1]);assert.equal(state.complete,true);}
  }
  await exercise(false);
  await exercise(true);
});

test("widget bridge times out once and ignores a late reply", async () => {
  const bundled = await build({ entryPoints: [new URL("../worker/widget-tool-call.ts", import.meta.url).pathname], bundle: true, platform: "node", format: "esm", write: false });
  const { WIDGET_TOOL_CALL_SCRIPT } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const timers = new Map(), sent = [], state = { nextId: 1, pending: new Map() };
  let timerId = 0;
  const parent = { postMessage(message) { sent.push(message); } };
  const window = { parent, setTimeout(fn, ms) { assert.equal(ms, 30_000); timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); } };
  const ctx = { window };
  runInNewContext(WIDGET_TOOL_CALL_SCRIPT, ctx);
  const call = (name) => ctx.callWidgetTool(name, {}, (method, params) => ctx.requestWidgetBridge(state, method, params));
  const first = call("commit_story_update");
  timers.get(1)(); timers.delete(1);
  await assert.rejects(first, /超时.*仍未确认/);
  const reply = (id, result) => ctx.receiveWidgetMessage(state, { source: parent, data: { jsonrpc: "2.0", id, result } }, () => {});
  reply(1, { verified: true });
  assert.equal(state.pending.size, 0);
  const status = call("inspect_commit_status");
  reply(2, { verified: true });
  assert.equal((await status).verified, true);
  assert.equal(timers.size, 0);
  assert.deepEqual(sent.map(({ method, params }) => [method, params.name]),
    [["tools/call", "commit_story_update"], ["tools/call", "inspect_commit_status"]]);
});

test("v43 hanging write and status calls release story-card controls without assuming failure", async () => {
  const worker = await loadWorker(), resource = await mcpCall(worker, makeEnv(), "resources/read", { uri:`ui://${LEGACY_NAMESPACE}/story-review-v43.html` });
  const html = resource.contents[0].text;
  const handler = html.match(/commit\.addEventListener\("click", async function \(\) \{[\s\S]*?\n      \}\);/)[0];
  const transport = html.match(/function callWidgetTool\([\s\S]*?\nfunction receiveWidgetMessage/)[0].replace(/function receiveWidgetMessage$/, "");
  let callback, timerId=0; const timers=new Map(), calls=[];
  const state={busy:false,complete:false,attempt:null,selected:new Set([0]),review:{changes:[{title:"原始事实"}]},commitPayload:{world_id:"world-mistport",mutation_id:"hang-widget-001",changes:[{title:"原始事实"}]}};
  const node={querySelectorAll:()=>[],setAttribute(){}};
  const commit={addEventListener:(_,fn)=>{callback=fn;}}, status={};
  const ctx={state,commit,status,changes:node,warnings:node,document:{querySelector:()=>node,getElementById:()=>node},setText:(n,t)=>{n.textContent=t;},commitChange:(base)=>({...base}),updateSelection(){commit.disabled=state.busy||state.complete;},bridgeRequest(method, params) { return ctx.requestWidgetBridge(state, method, params); },
    window:{parent:{postMessage(message){calls.push(message.params.name);}},setTimeout:(fn)=>{timers.set(++timerId,fn);return timerId;},clearTimeout:(id)=>timers.delete(id)}};
  Object.assign(state,{pending:new Map(),nextId:1});
  runInNewContext(transport+"\n"+handler,ctx);
  const submitted=callback();
  for(let i=0;i<10;i++)await Promise.resolve();
  timers.get(1)();timers.delete(1);
  for(let i=0;i<10;i++)await Promise.resolve();
  assert.deepEqual(calls,["commit_story_update","inspect_commit_status"]);
  assert.equal(state.busy,true);
  timers.get(2)();timers.delete(2);
  await submitted;
  assert.equal(state.busy,false);
  assert.equal(state.complete,false);
  assert.equal(commit.disabled,false);
  assert.match(commit.textContent,/重试相同内容/);
  assert.match(status.textContent,/仍未确认|未确认/);
  assert.equal(state.attempt.mutation_id,"hang-widget-001");
});

test("v43 advance-card retries a deep-frozen request after payload objects change", async () => {
  const worker=await loadWorker(), resource=await mcpCall(worker,makeEnv(),"resources/read",{uri:`ui://${LEGACY_NAMESPACE}/world-advance-v43.html`});
  const html=resource.contents[0].text;
  const handler=html.match(/commit\.addEventListener\("click",async function\(\)\{[\s\S]*?\n\}\);/)[0];
  const transport=html.match(/function callWidgetTool\([\s\S]*?\n\}/)[0];
  let callback;const writes=[];
  const state={busy:false,complete:false,attempt:null,review:{},payload:{world_id:"world-mistport",advance_id:"advance-frozen-001",clock:{label:"原时间"},outcomes:[{description:"原结果"}]}};
  const items={querySelectorAll:(selector)=>selector.includes(":checked")?[{dataset:{index:"0"}}]:[]},commit={addEventListener:(_,fn)=>{callback=fn;}},status={};
  const ctx={state,items,commit,status,set:(n,t)=>{n.textContent=t;},bridge:async(method,{name,arguments:args})=>{
    if(name==="inspect_commit_status")return {structuredContent:{status:"not_found"}};
    writes.push(JSON.parse(JSON.stringify(args)));if(writes.length===1)throw new Error("回执丢失");return {structuredContent:{verified:true,event_count:1}};
  }};
  runInNewContext(transport+"\n"+handler,ctx);
  await callback();
  state.payload.clock.label="改变时间";state.payload.outcomes[0].description="改变结果";
  await callback();assert.deepEqual(writes[0],writes[1]);assert.equal(state.complete,true);assert.equal(state.busy,false);
});

test("v40 character knowledge resolves aliases and ids but refuses ambiguous names", async () => {
  const bundled = await build({ stdin: { contents: 'export {characterSecrets,characterKnows} from "./lib/character-knowledge"; export {validateKnowledgeLeaks} from "./lib/turn-engine"; export {cloneDefaultLibrary} from "./lib/worldbook";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const { characterSecrets, characterKnows, validateKnowledgeLeaks, cloneDefaultLibrary } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const world = cloneDefaultLibrary().worlds[0], actor = world.entries.find((entry) => entry.id === "entry-elara");
  actor.aliases = ["小艾"];
  actor.secretFacts = [{ id:"secret-a", text:"传言王宫地下藏着密道", knownBy:["小艾"], certainty:"claim", sourceEvidence:"有人声称", createdAt:"2026-10-04" }];
  assert.equal(characterSecrets(world, actor.id)[0].certainty, "claim");
  assert.equal(characterSecrets(world, `entry:${world.id}:${actor.id}`)[0].fact, actor.secretFacts[0].text);
  assert.equal(characterKnows(world, "小艾", [actor.title]), true);
  assert.equal(validateKnowledgeLeaks(world, "小艾：传言王宫地下藏着密道").length, 0);
  assert.ok(validateKnowledgeLeaks(world, "陌生人：传言王宫地下藏着密道").length);
  world.entries.push({...structuredClone(actor),id:"duplicate",secretFacts:[]});
  assert.equal(characterSecrets(world, "小艾").length, 0);
  assert.equal(characterSecrets(world, actor.id).length, 0);
  actor.secretFacts[0].knownBy = [actor.id];
  assert.equal(characterSecrets(world, actor.id).length, 1);
  assert.equal(characterSecrets(world, "duplicate").length, 0);
});

test("v40 automatic knowledge stays GM-only and reports long or omitted facts", async () => {
  const bundled = await build({ stdin: { contents: 'export {prepareAutomaticContext} from "./lib/automatic-context"; export {cloneDefaultLibrary} from "./lib/worldbook";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const { prepareAutomaticContext, cloneDefaultLibrary } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library = cloneDefaultLibrary(), world = library.worlds[0];
  const actor = world.entries.find((entry) => entry.id === "entry-elara");
  world.protagonistId = actor.id;
  actor.secretFacts = [{id:"secret-b",text:"幕后传言暗门通往禁地",knownBy:[actor.id],certainty:"claim",sourceEvidence:"听闻",createdAt:"2026-10-04"}];
  const original = JSON.stringify(library);
  const pack = prepareAutomaticContext(library, world.id, "继续", 6000, "https://example.com");
  assert.equal(pack.character_knowledge.characters[0].known_secrets[0].certainty, "claim");
  assert.match(pack.text, /幕后传言暗门通往禁地（claim/);
  assert.match(pack.text, /\[claim\] 已知秘密 entry-elara\/secret-b/);
  assert.equal(pack.text.split("幕后传言暗门通往禁地").length - 1, 1, "knowledge map references an already loaded secret without repeating its body");
  assert.doesNotMatch(pack.player_text, /幕后传言暗门通往禁地|角色知情范围/);
  assert.equal(JSON.stringify(library), original);
  actor.secretFacts[0].text = "极长秘密。".repeat(2000);
  const large = prepareAutomaticContext(library, world.id, "继续", 6000, "https://example.com");
  assert.equal(large.character_knowledge.characters[0].omitted_count, 1);
  assert.ok(large.context_manifest.read_before_play.some((item) => item.tool === "inspect_character_knowledge" && item.arguments.character === actor.id));
  assert.equal(large.automatic_read.ready_for_play, false);
});

test("v41 stale continuation returns refresh instructions without new snapshot content", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const world_id = "world-mistport", id = `entry:${world_id}:entry-elara`;
  const first = JSON.parse((await call("fetch", { id, max_chars:1000 })).content[0].text);
  const guard = { expected_checkpoint_id:first.metadata.source_checkpoint_id, expected_branch_id:first.metadata.source_branch_id };
  assert.ok(guard.expected_checkpoint_id);
  const same = JSON.parse((await call("fetch", { id, ...guard })).content[0].text);
  assert.equal(same.id,id);
  const draft = await call("review_story_update", { world_id,mutation_id:"guard-changed-001",raw_text:"场景推进。",session_title:"新的场景",current_scene:"新地点",changes:[] });
  await call("commit_story_update",draft.structuredContent.commit_payload);
  const before = JSON.stringify(await readRowLibrary(env));
  const stale = JSON.parse((await call("fetch", {id,offset_chars:1000,...guard})).content[0].text);
  assert.equal(stale.status,"snapshot_changed");
  assert.equal(stale.text,undefined);
  assert.equal(stale.next_call.tool,"resume_world");
  const batch = JSON.parse((await call("fetch_many", {requests:[{id,...guard},{id}]})).content[0].text);
  assert.equal(batch.results[0].status,"snapshot_changed");
  assert.equal(batch.results[0].item,undefined);
  assert.equal(batch.results[1].status,"ok");
  for(const name of ["inspect_character_knowledge","list_world_agendas"]){
    const result=await call(name,{world_id,...guard,...(name==="inspect_character_knowledge"?{character:"entry-elara"}:{})});
    assert.equal(result.structuredContent.status,"snapshot_changed");
    assert.equal(result.structuredContent.known_secrets,undefined);
    assert.equal(result.structuredContent.agendas,undefined);
  }
  assert.equal(JSON.stringify(await readRowLibrary(env)),before);
  const wrongBranch = JSON.parse((await call("fetch",{id,expected_branch_id:"other-branch"})).content[0].text);
  assert.equal(wrongBranch.status,"snapshot_changed");
  const current = JSON.parse((await call("fetch",{id})).content[0].text);
  await call("rewind_branch",{world_id});
  const rewound = JSON.parse((await call("fetch",{id,expected_checkpoint_id:current.metadata.source_checkpoint_id})).content[0].text);
  assert.equal(rewound.status,"snapshot_changed");
});

test("v41 long-card continuation carries checkpoint and branch expectations", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const world_id="world-pagination", id=`entry:${world_id}:long-card`;
  env.DB.row={owner_id:"site-owner",revision:1,updated_at:"2026-10-04",library_json:JSON.stringify({version:1,activeWorldId:world_id,sessions:[],worlds:[{id:world_id,name:"分页世界",genre:"测试",premise:"测试",entries:[{id:"long-card",type:"其他",title:"长核心卡",subtitle:"",content:"中文规则。".repeat(4000),tags:["核心"],triggers:[],priority:100,mode:"always",pinned:true,createdAt:"2026-10-04",updatedAt:"2026-10-04"}]}]})};
  const call=(name,args)=>mcpCall(worker,env,"tools/call",{name,arguments:args});
  const first=JSON.parse((await call("fetch",{id,max_chars:1000})).content[0].text);
  assert.equal(first.next_call.arguments.expected_checkpoint_id,first.metadata.source_checkpoint_id);
  const next=JSON.parse((await call(first.next_call.tool,first.next_call.arguments)).content[0].text);
  assert.equal(next.metadata.start_char,1000);
  const pack=(await call("prepare_turn",{world_id})).structuredContent;
  const pending=pack.context_manifest.read_before_play.find((row)=>row.tool==="fetch");
  assert.equal(pending.arguments.expected_checkpoint_id,pack.head_checkpoint_id);
  assert.equal(pending.arguments.expected_branch_id,pack.branch_id);
  assert.equal(pending.arguments.expected_read_version,pack.source_read_version);
  assert.equal(first.next_call.arguments.expected_read_version,first.metadata.source_read_version);
});

test("v42 world metadata edits invalidate guarded reads without a new HEAD", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const world_id = "world-mistport", id = `world:${world_id}`;
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const initial = (await call("prepare_turn", { world_id })).structuredContent;
  assert.match(initial.source_read_version, /^rv3-[a-f0-9]{64}$/);
  const first = JSON.parse((await call("fetch", { id })).content[0].text);
  assert.equal(first.metadata.source_read_version, initial.source_read_version);
  await call("set_world_save_policy", { world_id, mode: "manual" });
  const current = (await call("prepare_turn", { world_id })).structuredContent;
  assert.equal(current.head_checkpoint_id, initial.head_checkpoint_id);
  assert.notEqual(current.source_read_version, initial.source_read_version);
  const guard = { expected_checkpoint_id: initial.head_checkpoint_id, expected_read_version: initial.source_read_version };
  const before = JSON.stringify(await readRowLibrary(env));
  const stale = JSON.parse((await call("fetch", { id, ...guard })).content[0].text);
  assert.equal(stale.status, "snapshot_changed");
  assert.equal(stale.text, undefined);
  for (const name of ["inspect_character_knowledge", "list_world_agendas"]) {
    const result = (await call(name, { world_id, ...guard, ...(name === "inspect_character_knowledge" ? { character: "entry-elara" } : {}) })).structuredContent;
    assert.equal(result.status, "snapshot_changed");
    assert.equal(result.known_secrets, undefined);
    assert.equal(result.agendas, undefined);
  }
  const batch = JSON.parse((await call("fetch_many", { requests: [{ id, ...guard }, { id, expected_read_version: current.source_read_version }] })).content[0].text);
  assert.equal(batch.results[0].status, "snapshot_changed");
  assert.equal(batch.results[1].status, "ok");
  assert.equal(JSON.stringify(await readRowLibrary(env)), before);
});

test("v42 read versions are world-local, include same-timestamp body edits, and preserve deferred guards", async () => {
  const bundled = await build({ stdin: { contents: 'export {worldReadVersion,fetchSnapshotItem} from "./lib/read-snapshot"; export {fetchMany} from "./lib/batch-read"; export {cloneDefaultLibrary} from "./lib/worldbook";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const { worldReadVersion, fetchSnapshotItem, fetchMany, cloneDefaultLibrary } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library = cloneDefaultLibrary(), world = library.worlds[0];
  const original = await worldReadVersion(library, world.id);
  library.activeWorldId = "another-world";
  library.worlds.push({ ...world, id: "another-world", premise: "其他世界改了" });
  library.sessions.push({ id: "elsewhere", worldId: "another-world", summary: "无关修改" });
  assert.equal(await worldReadVersion(library, world.id), original);
  const cache = new Map();
  const p1 = worldReadVersion(library, world.id, cache), p2 = worldReadVersion(library, world.id, cache);
  assert.equal(await p1, await p2);
  assert.equal(cache.size, 1);
  for (const field of ["name", "genre", "premise"]) {
    const saved = world[field]; world[field] += "修改";
    assert.notEqual(await worldReadVersion(library, world.id), original);
    world[field] = saved;
  }
  world.entries[0].content += "正文变了，时间戳没变。";
  assert.notEqual(await worldReadVersion(library, world.id), original);
  const stale = await fetchSnapshotItem(library, { id: `entry:${world.id}:${world.entries[0].id}`, expected_read_version: original }, "https://example.com", 1000);
  assert.equal(stale.status, "snapshot_changed");
  const current = await worldReadVersion(library, world.id);
  world.entries[0].content = "长规则。".repeat(1000);
  const readVersion = await worldReadVersion(library, world.id);
  const requests = [{ id: `entry:${world.id}:${world.entries[0].id}`, expected_read_version: readVersion }, { id: `world:${world.id}`, expected_read_version: current }];
  const batch = await fetchMany(library, requests, "https://example.com", 1000, 1000);
  assert.equal(batch.results[1].status, "deferred");
  assert.deepEqual(batch.results[1].next_call.arguments, { ...requests[1], max_chars: 1000 });
});

test("v44 knowledge pages reconstruct long facts, preserve certainty and block encoded material", async () => {
  const worker=await loadWorker(),env=makeEnv(),world_id="knowledge-paged";
  const long="传言中的秘密。".repeat(1500);
  const actor={id:"actor",type:"角色",title:"知情角色",subtitle:"主角",content:"公开身份",tags:["主角"],triggers:[],priority:100,mode:"always",pinned:true,createdAt:"2026-10-04",updatedAt:"2026-10-04",secretFacts:[
    {id:"long",text:long,knownBy:["actor"],certainty:"claim"},
    {id:"encoded",text:"A".repeat(5000),knownBy:["actor"],certainty:"confirmed"},
    ...Array.from({length:15},(_,i)=>({id:`short-${i}`,text:`已登记秘密${i}`,knownBy:["actor"],certainty:"inference"})),
  ]};
  env.DB.row={owner_id:"site-owner",revision:1,updated_at:"2026-10-04",library_json:JSON.stringify({version:1,activeWorldId:world_id,sessions:[],worlds:[{id:world_id,name:"分页知情",genre:"测试",premise:"测试",protagonistId:"actor",entries:[actor]}]})};
  const frozen=JSON.stringify(await readRowLibrary(env));
  const call=(name,args)=>mcpCall(worker,env,"tools/call",{name,arguments:args});
  let request={tool:"inspect_character_knowledge",arguments:{world_id,character:"actor",max_chars:1000,limit:2}},assembled="",pages=0,blocked=0;
  const shortIds=new Set();
  while(request){
    assert.ok(++pages<30,"cursor must make progress");
    const result=(await call(request.tool,request.arguments)).structuredContent;
    assert.equal(result.status,"ok");
    assert.ok(result.returned_chars<=1000);
    assert.equal(result.total_known,17);
    assert.equal(result.returned_chars,result.known_secrets.reduce((n,fact)=>n+fact.fact.length,0));
    for(const fact of result.known_secrets){
      if(fact.fact_id==="long"){assert.equal(fact.start_char,assembled.length);assert.equal(fact.certainty,"claim");assembled+=fact.fact;}
      else if(fact.fact_id==="encoded"){assert.equal(fact.blocked_content,true);assert.doesNotMatch(fact.fact,/A{512}/);blocked++;}
      else {assert.equal(fact.certainty,"inference");shortIds.add(fact.fact_id);}
    }
    request=result.next_call;
    if(request){assert.equal(request.arguments.expected_read_version,result.source_read_version);assert.ok(request.arguments.expected_checkpoint_id);assert.ok(request.arguments.expected_branch_id);}
    else assert.equal(result.pagination_complete,true);
  }
  assert.equal(assembled,long);assert.equal(blocked,1);assert.equal(shortIds.size,15);
  assert.equal(JSON.stringify(await readRowLibrary(env)),frozen);
  const initial=(await call("inspect_character_knowledge",{world_id,character:"actor",max_chars:1000})).structuredContent;
  const guard=initial.next_call.arguments;
  const library=await readRowLibrary(env);library.worlds[0].premise="资料变了";
  env.DB.row.library_json=JSON.stringify(library);
  const stale=(await call("inspect_character_knowledge",guard)).structuredContent;
  assert.equal(stale.status,"snapshot_changed");assert.equal(stale.known_secrets,undefined);
});

test("v44 automatic knowledge supplementation skips only full facts from the same read version", async () => {
  const worker=await loadWorker(),env=makeEnv(),world_id="knowledge-supplement";
  const actor={id:"actor",type:"角色",title:"审核角色",subtitle:"主角",content:"身份",tags:["主角"],triggers:[],priority:100,mode:"always",pinned:true,createdAt:"2026-10-04",updatedAt:"2026-10-04",secretFacts:Array.from({length:16},(_,i)=>({id:`fact-${i}`,text:`第${i}条角色秘密`,knownBy:["actor"],certainty:"confirmed"}))};
  env.DB.row={owner_id:"site-owner",revision:1,updated_at:"2026-10-04",library_json:JSON.stringify({version:1,activeWorldId:world_id,sessions:[],worlds:[{id:world_id,name:"补查知情",genre:"测试",premise:"测试",protagonistId:"actor",entries:[actor]}]})};
  const call=(name,args)=>mcpCall(worker,env,"tools/call",{name,arguments:args});
  const pack=(await call("prepare_turn",{world_id})).structuredContent;
  const known=pack.character_knowledge.characters[0].known_secrets;
  assert.equal(known.length,12);
  const pending=pack.context_manifest.read_before_play.find((item)=>item.tool==="inspect_character_knowledge");
  assert.equal(pending.arguments.exclude_fact_refs.length,12);
  assert.equal(pending.arguments.expected_read_version,pack.source_read_version);
  const supplement=(await call(pending.tool,pending.arguments)).structuredContent;
  assert.equal(supplement.known_secrets.length,4);assert.equal(supplement.excluded_count,12);
  assert.equal(supplement.next_call,null);
  assert.ok(supplement.known_secrets.every((fact)=>!known.some((loaded)=>loaded.fact_id===fact.fact_id)));
  const noVersion={...pending.arguments};delete noVersion.expected_read_version;
  assert.equal((await call(pending.tool,noVersion)).structuredContent.status,"requires_refresh");
  const invalid=(await call("inspect_character_knowledge",{world_id,character:"actor",offset_facts:999})).structuredContent;
  assert.equal(invalid.status,"invalid_cursor");assert.equal(invalid.known_secrets,undefined);assert.equal(invalid.next_call.tool,"resume_world");
});

test("v45 indexed knowledge matching agrees with legacy identity and ambiguity rules", async () => {
  const bundled=await build({stdin:{contents:'export {createKnowledgeResolver,characterIdentity,characterSecrets} from "./lib/character-knowledge"; export {cloneDefaultLibrary} from "./lib/worldbook";',resolveDir:new URL("..",import.meta.url).pathname},bundle:true,platform:"node",format:"esm",write:false});
  const {createKnowledgeResolver,characterIdentity,characterSecrets,cloneDefaultLibrary}=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library=cloneDefaultLibrary(),world=library.worlds[0],actor=world.entries.find((entry)=>entry.id==="entry-elara");
  actor.aliases=[" 小艾 ","小艾","ＡＢＣ"];
  const duplicate={...structuredClone(actor),id:"duplicate-actor",aliases:["小艾","abc"],secretFacts:[]};world.entries.push(duplicate);
  const resolver=createKnowledgeResolver(world);
  const normalize=(s)=>s.normalize("NFKC").trim().toLocaleLowerCase();
  const oldKnows=(character,knownBy)=>{
    const viewer=characterIdentity(world,character);if(viewer.status==="ambiguous")return false;
    return knownBy.some((name)=>{const owner=characterIdentity(world,name);if(owner.status==="ambiguous")return false;
      return viewer.status==="resolved"&&owner.status==="resolved"?viewer.candidates[0].id===owner.candidates[0].id:viewer.status==="name_only"&&owner.status==="name_only"&&normalize(character)===normalize(name);});
  };
  const queries=[actor.id,actor.title,`entry:${world.id}:${actor.id}`,duplicate.id,"小艾","abc","ＡＢＣ","未建实体"," 未建实体 ","entry:other:entry-elara",...world.entries.map((entry)=>entry.title)];
  for(const query of queries){
    const old=characterIdentity(world,query),indexed=resolver.identity(query);
    assert.equal(indexed.status,old.status);assert.deepEqual(indexed.candidates.map((entry)=>entry.id),old.candidates.map((entry)=>entry.id));
    for(const owner of queries)assert.equal(resolver.knows(query,[owner]),oldKnows(query,[owner]),`${query} / ${owner}`);
  }
  actor.secretFacts=[{id:"named",text:"不会给重名角色授权",knownBy:["小艾"],certainty:"confirmed"},{id:"exact",text:"明确 ID 授权",knownBy:[actor.id],certainty:"claim"}];
  assert.deepEqual(characterSecrets(world,actor.id).map((fact)=>fact.fact_id),["exact"]);
  duplicate.aliases=[];duplicate.title="另一个角色";
  assert.equal(createKnowledgeResolver(world).identity("小艾").status,"resolved");
  assert.ok(characterSecrets(world,actor.id).some((fact)=>fact.fact_id==="named"));
  const another={...world,id:"other",entries:[{...actor,id:"other-actor",title:"别的角色",aliases:[]}]};
  assert.equal(createKnowledgeResolver(another).knows(actor.id,["other-actor"]),false);
});

test("v45 thousand-entity automatic knowledge scans the entity table a bounded number of times", async () => {
  const bundled=await build({stdin:{contents:'export {automaticCharacterKnowledge} from "./lib/character-knowledge"; export {validateKnowledgeLeaks} from "./lib/turn-engine"; export {cloneDefaultLibrary} from "./lib/worldbook";',resolveDir:new URL("..",import.meta.url).pathname},bundle:true,platform:"node",format:"esm",write:false});
  const {automaticCharacterKnowledge,validateKnowledgeLeaks,cloneDefaultLibrary}=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const world=cloneDefaultLibrary().worlds[0],base=world.entries.find((entry)=>entry.type==="角色");
  const entries=Array.from({length:1000},(_,i)=>({...base,id:`entity-${i}`,title:`人物${i}`,aliases:[`别名${i}`],secretFacts:[{id:`secret-${i}`,text:`第${i}条秘密事实`,knownBy:["entity-0"],certainty:"confirmed"}]}));
  let scans=0;Object.defineProperty(world,"entries",{get(){scans++;return entries;},configurable:true});
  world.stateEvents=[];
  const pack=automaticCharacterKnowledge(world,Array.from({length:6},(_,i)=>`entity-${i}`),"entity-0","");
  assert.equal(pack.characters.length,6);assert.equal(pack.characters[0].total_known,1000);
  assert.equal(pack.characters[0].known_secrets.length,12);assert.equal(pack.characters[0].omitted_count,988);
  assert.ok(pack.characters.slice(1).every((character)=>character.total_known===0));
  assert.ok(scans<=10,`expected bounded table passes, got ${scans}`);
  scans=0;
  assert.equal(validateKnowledgeLeaks(world,"别名0：第0条秘密事实").length,0);
  assert.ok(scans<=3,`leak validation should share one index, got ${scans}`);
  assert.ok(validateKnowledgeLeaks(world,"别名1：第0条秘密事实").length>0);
});

test("v46 delta and selection pagination carry read guards and reject same-HEAD metadata changes", async () => {
  const worker=await loadWorker(),env=makeEnv(),world_id="world-mistport";
  const call=(name,args)=>mcpCall(worker,env,"tools/call",{name,arguments:args});
  const root=(await call("prepare_turn",{world_id})).structuredContent;
  const facts=["潮汐门开启","灯塔点亮","钟楼敲响"];
  const draft=(await call("review_story_update",{world_id,mutation_id:"paged-delta-001",raw_text:facts.join("。"),session_title:"三个事件",changes:facts.map((text)=>({action:"new",type:"事件",title:text,facts:[text],evidence:text,confidence:"high",certainty:"confirmed"}))})).structuredContent;
  const committed=await call("commit_story_update",draft.commit_payload);assert.equal(committed.isError,undefined,JSON.stringify(committed));
  const args={world_id,branch_id:root.branch_id,since_checkpoint_id:root.head_checkpoint_id,limit:1};
  const delta=JSON.parse((await call("get_world_changes",args)).content[0].text);
  assert.ok(delta.total_changes>=3);assert.equal(delta.next_call.tool,"get_world_changes");
  assert.equal(delta.next_call.arguments.expected_read_version,delta.source_read_version);
  assert.equal(delta.next_call.arguments.expected_checkpoint_id,delta.checkpoint_id);
  const second=JSON.parse((await call(delta.next_call.tool,delta.next_call.arguments)).content[0].text);
  assert.equal(second.source_read_version,delta.source_read_version);assert.notEqual(second.changes[0].id,delta.changes[0].id);
  const selection=(await call("inspect_turn_context",{world_id,player_action:"调查潮汐门",budget_tokens:6000,limit:1})).structuredContent;
  assert.equal(selection.next_call.tool,"inspect_turn_context");
  assert.equal(selection.next_call.arguments.player_action,"调查潮汐门");
  assert.equal(selection.next_call.arguments.budget_tokens,6000);
  assert.equal(selection.next_call.arguments.expected_read_version,selection.source_read_version);
  const nextSelection=(await call(selection.next_call.tool,selection.next_call.arguments)).structuredContent;
  assert.equal(nextSelection.source_read_version,selection.source_read_version);assert.equal(nextSelection.selection.length,1);
  await call("set_world_save_policy", { world_id, mode: "manual" });
  const changed=(await call("prepare_turn",{world_id})).structuredContent;
  assert.equal(changed.head_checkpoint_id,selection.head_checkpoint_id);
  const frozen=JSON.stringify(await readRowLibrary(env));
  for(const request of [delta.next_call,selection.next_call]){
    const stale=await call(request.tool,request.arguments);const result=stale.structuredContent||JSON.parse(stale.content[0].text);
    assert.equal(result.status,"snapshot_changed");assert.equal(result.changes,undefined);assert.equal(result.selection,undefined);assert.equal(result.next_call.tool,"resume_world");
  }
  assert.equal(JSON.stringify(await readRowLibrary(env)),frozen);
});

test("v46 delta completion refreshes changed context and stale pagination never writes", async () => {
  const worker=await loadWorker(),env=makeEnv(),world_id="world-mistport";
  const call=(name,args)=>mcpCall(worker,env,"tools/call",{name,arguments:args});
  const root=(await call("prepare_turn",{world_id})).structuredContent;
  const draft=(await call("review_story_update",{world_id,mutation_id:"delta-context-001",raw_text:"抵达码头",session_title:"新位置",current_scene:"码头",changes:[]})).structuredContent;
  await call("commit_story_update",draft.commit_payload);
  const complete=JSON.parse((await call("get_world_changes",{world_id,branch_id:root.branch_id,since_checkpoint_id:root.head_checkpoint_id})).content[0].text);
  assert.equal(complete.next_offset,null);assert.equal(complete.requires_refresh,true);assert.equal(complete.next_call.tool,"resume_world");
  const selection=(await call("inspect_turn_context",{world_id,limit:1})).structuredContent;
  await call("rewind_branch",{world_id});
  const before=JSON.stringify(await readRowLibrary(env));
  const stale=(await call(selection.next_call.tool,selection.next_call.arguments)).structuredContent;
  assert.equal(stale.status,"snapshot_changed");assert.equal(stale.selection,undefined);
  assert.equal(JSON.stringify(await readRowLibrary(env)),before);
  const missing=(await call("inspect_turn_context",{world_id:"not-a-world"})).structuredContent;
  assert.equal(missing.status,"not_found");assert.equal(missing.selection,undefined);
});

test("v47 widget bridge accepts only its parent host and clears completed timers", async () => {
  const bundled=await build({entryPoints:[new URL("../worker/widget-tool-call.ts",import.meta.url).pathname],bundle:true,platform:"node",format:"esm",write:false});
  const {WIDGET_TOOL_CALL_SCRIPT}=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const timers=new Map(),posted=[],accepted=[];let timerId=0;
  const parent={postMessage:(message)=>posted.push(message)};
  const ctx={window:{parent,setTimeout:(fn)=>{timers.set(++timerId,fn);return timerId;},clearTimeout:(id)=>timers.delete(id)}};
  runInNewContext(WIDGET_TOOL_CALL_SCRIPT,ctx);
  const state={pending:new Map(),nextId:1};
  let settled=false;
  const pending=ctx.callWidgetTool("commit_story_update",{mutation_id:"parent-only-001"},(method,args)=>ctx.requestWidgetBridge(state,method,args));
  pending.then(()=>{settled=true;});
  const reply={jsonrpc:"2.0",id:1,result:{structuredContent:{verified:true}}};
  const notification={jsonrpc:"2.0",method:"ui/notifications/tool-result",params:{review:{title:"宿主审核"}}};
  for(const source of [{},null,undefined]){
    ctx.receiveWidgetMessage(state,{source,data:reply},(value)=>accepted.push(value));
    ctx.receiveWidgetMessage(state,{source,data:notification},(value)=>accepted.push(value));
  }
  await Promise.resolve();assert.equal(settled,false);assert.equal(state.pending.size,1);assert.equal(timers.size,1);assert.equal(accepted.length,0);
  ctx.receiveWidgetMessage(state,{source:parent,data:{...notification,jsonrpc:"1.0"}},(value)=>accepted.push(value));
  assert.equal(accepted.length,0);
  ctx.receiveWidgetMessage(state,{source:parent,data:notification},(value)=>accepted.push(value));
  assert.equal(accepted.length,1);
  ctx.receiveWidgetMessage(state,{source:parent,data:reply},(value)=>accepted.push(value));
  assert.equal((await pending).structuredContent.verified,true);assert.equal(state.pending.size,0);assert.equal(timers.size,0);
  ctx.receiveWidgetMessage(state,{source:parent,data:{...reply,result:{verified:false}}},()=>{});
  assert.equal(state.pending.size,0);assert.equal(posted.length,1);assert.equal(posted[0].method,"tools/call");
});

test("v47 widget bridge cleans errors, timeouts and failed sends without resubmitting", async () => {
  const bundled=await build({entryPoints:[new URL("../worker/widget-tool-call.ts",import.meta.url).pathname],bundle:true,platform:"node",format:"esm",write:false});
  const {WIDGET_TOOL_CALL_SCRIPT}=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  let timerId=0,sends=0;const timers=new Map();
  const parent={postMessage:()=>{sends++;}},ctx={window:{parent,setTimeout:(fn)=>{timers.set(++timerId,fn);return timerId;},clearTimeout:(id)=>timers.delete(id)}};
  runInNewContext(WIDGET_TOOL_CALL_SCRIPT,ctx);const state={pending:new Map(),nextId:1};
  const rejected=ctx.requestWidgetBridge(state,"tools/call",{});
  ctx.receiveWidgetMessage(state,{source:parent,data:{jsonrpc:"2.0",id:1,error:{message:"明确宿主错误"}}},()=>{});
  await assert.rejects(rejected,/明确宿主错误/);assert.equal(timers.size,0);assert.equal(state.pending.size,0);
  const timed=ctx.requestWidgetBridge(state,"tools/call",{});
  const [id,fire]=[...timers][0];timers.delete(id);fire();
  await assert.rejects(timed,/超时.*仍未确认/);assert.equal(state.pending.size,0);
  ctx.receiveWidgetMessage(state,{source:parent,data:{jsonrpc:"2.0",id:2,result:{verified:true}}},()=>{});
  assert.equal(state.pending.size,0);
  parent.postMessage=()=>{sends++;throw new Error("无法发送");};
  await assert.rejects(ctx.requestWidgetBridge(state,"tools/call",{}),/无法发送/);
  assert.equal(state.pending.size,0);assert.equal(timers.size,0);assert.equal(sends,3);
  const worker=await loadWorker(),env=makeEnv();
  for(const uri of [`ui://${LEGACY_NAMESPACE}/story-review-v57.html`,`ui://${LEGACY_NAMESPACE}/world-advance-v57.html`]){
    const resource=await mcpCall(worker,env,"resources/read",{uri});
    assert.match(resource.contents[0].text,/return requestWidgetBridge\(state/);
    assert.match(resource.contents[0].text,/receiveWidgetMessage\(state,[ ]?event/);
    assert.match(resource.contents[0].text,/event.source !== window.parent/);
  }
});

test("v47 read fingerprints cover working plans and clocks even if an imported HEAD differs", async () => {
  const bundled=await build({stdin:{contents:'export {worldReadVersion,checkReadSnapshot} from "./lib/read-snapshot"; export {cloneDefaultLibrary,ensureWorldBranches,activeCheckpoint} from "./lib/worldbook";',resolveDir:new URL("..",import.meta.url).pathname},bundle:true,platform:"node",format:"esm",write:false});
  const {worldReadVersion,checkReadSnapshot,cloneDefaultLibrary,ensureWorldBranches,activeCheckpoint}=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library=cloneDefaultLibrary();
  library.worlds[0]=ensureWorldBranches(library.worlds[0],library.sessions);
  const world=library.worlds[0],head=activeCheckpoint(world),checkpoint=head.id;
  const version=await worldReadVersion(library,world.id);
  assert.match(version,/^rv3-/);
  for(const [field,value] of [["clock",{tick:123,unit:"day",label:"导入资料时间"}],["agendas",[{id:"imported",actor:"旧资料角色",objective:"新计划"}]],["offscreenEvents",[{id:"imported-event",description:"导入的新幕后结果"}]]]){
    const original=world[field];world[field]=value;
    assert.equal(activeCheckpoint(world).id,checkpoint);
    assert.notEqual(await worldReadVersion(library,world.id),version);
    const guarded=await checkReadSnapshot(library,world.id,{expected_read_version:version});
    assert.equal(guarded.status,"snapshot_changed");
    world[field]=original;
  }
  assert.equal(await worldReadVersion(library,world.id),version);
});

test("v49 priorities and fact provenance flow from review through commit into runtime", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const cases = [
    ["全局边界", "规则", "任何场景都不得替玩家决定行动。", "high", {}],
    ["房间规则", "规则", "进入档案室必须登记。", "medium", { applies_to: ["档案室"] }],
    ["旅人身份", "角色", "旅人的真实身份是失踪的继承人。", "high", { tier: "auto" }],
    ["当前伤势", "角色", "旅人左臂受伤。", "medium", { memory_kind: "state" }],
    ["临时旗帜", "其他", "码头今天换了新旗帜。", "low", {}],
    ["移动记录", "事件", "旅人随后去了酒馆。", "low", { tier: "auto" }],
    ["酒馆线索", "事件", "旅人随后去了酒馆，发现钥匙线索。", "medium", {}],
    ["停战协议", "事件", "双方签署停战协议。", "medium", {}],
    ["陌生设定", "其他", "蓝石每到夜晚会发出嗡声。", "medium", {}],
    ["伪造重要性", "其他", "码头有蓝石。", "medium", { classification_reason: "这是任何场景必须遵守的核心身份与世界底层规则。", tags: ["核心身份"], subtitle: "全局叙事规则" }],
    ["未经确认", "其他", "有人声称蓝石能治伤。", "medium", { certainty: undefined }],
    ["低可信提取", "其他", "船上有银币。", "low", { confidence: "low" }],
    ["移动中的救援", "事件", "旅人路过码头并救下了孩子。", "medium", {}],
  ];
  const changes = cases.map(([title, type, fact, , extra]) => ({ action: "new", type, title, facts: [fact], evidence: fact, certainty: "confirmed", confidence: "high", ...extra }));
  const before = JSON.stringify(env.DB.row);
  const prepared = await call("review_story_update", { world_id: "world-mistport", raw_text: cases.map((item) => item[2]).join("\n"), session_title: "自动分级", changes });
  assert.equal(prepared.isError, undefined, JSON.stringify(prepared));
  assert.equal(JSON.stringify(env.DB.row), before, "preparing priorities must remain read-only");
  const review = prepared.structuredContent.review;
  assert.deepEqual(review.changes.map((change) => change.tier), cases.map((item) => item[3]));
  assert.ok(review.changes.every((change) => change.classification_audit.requested === "auto" && !change.classification_audit.changed));
  assert.ok(review.changes.every((change) => /系统自动分级/.test(change.classification_reason)));
  assert.ok(review.changes.slice(0, 10).every((change) => change.review_level === "safe"), "automatic defaults should not create attention warnings");
  assert.equal(review.changes[10].certainty, "disputed");
  assert.equal(review.changes[10].review_level, "attention", "missing certainty must remain visible");
  // Old clients can still echo the review without causing additional-property errors.
  const committed = await call("commit_story_update", { ...prepared.structuredContent.commit_payload, changes: review.changes });
  assert.equal(committed.structuredContent.verified, true, JSON.stringify(committed));
  const world = (await readRowLibrary(env)).worlds[0];
  for (const [title, , , expected] of cases) {
    const entry = world.entries.find((item) => item.title === title);
    assert.equal(entry.tier, expected, title);
    const fetched = JSON.parse((await call("fetch", { id: `entry:${world.id}:${entry.id}` })).content[0].text);
    assert.equal(fetched.metadata.tier, expected, `${title}: effective tier must match the card`);
    assert.equal("classification_audit" in entry, false);
    if (entry.visibility !== "gm_only") {
      assert.ok(entry.atomicFacts.every((fact) => fact.sourceSessionId === committed.structuredContent.session_id || fact.sourceSessionId.startsWith("session-")));
      assert.ok(entry.atomicFacts.every((fact) => fact.id && fact.sourceEvidence && fact.certainty));
    }
  }
  const pack = (await call("prepare_turn", { world_id: world.id, player_action: "继续" })).structuredContent;
  assert.match(pack.rule_prompt.text, /任何场景都不得替玩家决定行动/);
  assert.match(pack.text, /旅人的真实身份是失踪的继承人/);
  assert.doesNotMatch(pack.text, /进入档案室必须登记/);
  assert.doesNotMatch(pack.text, /码头今天换了新旗帜/);
  assert.equal(pack.fact_selection, undefined, "routine play should not echo all diagnostic fact metadata");
  const scoped = (await call("prepare_turn", { world_id: world.id, player_action: "进入档案室" })).structuredContent;
  assert.match(scoped.rule_prompt.text, /进入档案室必须登记/);
  const audit = (await call("inspect_turn_context", { world_id: world.id })).structuredContent;
  assert.ok(audit.fact_selection.some((item) => item.facts.some((fact) => fact.status === "included" && fact.source_session_id)));
});

test("v49 local additions preserve established core memory and their separate certainty", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const create = await call("review_story_update", { world_id: "world-mistport", raw_text: "洛雅的真实身份是北境继承人。", session_title: "确认身份", changes: [{ action: "new", type: "角色", title: "洛雅", facts: ["洛雅的真实身份是北境继承人。"], evidence: "洛雅的真实身份是北境继承人。", certainty: "confirmed", confidence: "high", tier: "auto" }] });
  await call("commit_story_update", create.structuredContent.commit_payload);
  const entry = (await readRowLibrary(env)).worlds[0].entries.find((item) => item.title === "洛雅");
  for (const certainty of ["confirmed", "claim", "confirmed"]) {
    const raw_text = certainty === "claim" ? "洛雅声称自己路过南门。" : "洛雅路过南门。";
    const prepared = await call("review_story_update", { world_id: "world-mistport", raw_text, session_title: "局部补充", changes: [{ action: "update", target_id: entry.id, type: "角色", title: entry.title, facts: [raw_text], evidence: raw_text, certainty, confidence: "high" }] });
    const change = prepared.structuredContent.review.changes[0];
    assert.equal(change.tier, "high");
    assert.match(change.classification_reason, /已有核心记忆/);
    assert.equal(change.certainty, certainty);
    const committed = await call("commit_story_update", prepared.structuredContent.commit_payload);
    assert.equal(committed.structuredContent.verified, true);
    const fetched = JSON.parse((await call("fetch", { id: `entry:world-mistport:${entry.id}` })).content[0].text);
    assert.equal(fetched.metadata.tier, "high");
    if (certainty === "claim") {
      assert.match(fetched.text, /【角色声称】洛雅声称/);
      assert.equal(fetched.metadata.certainty, "mixed");
      const saved = (await readRowLibrary(env)).worlds[0].entries.find((item) => item.id === entry.id);
      assert.equal(saved.atomicFacts.at(-1).certainty, "claim");
      assert.notEqual(saved.atomicFacts.at(-1).tier, "high");
    }
  }
});

test("v49 long-card middle facts survive selection, copies, manual edits and rewind", async () => {
  const bundled = await build({ stdin: { contents: 'export {applyStoryUpdate,copyEntries,hasCurrentFacts,ensureWorldBranches,activeCheckpoint,rewindStoryBranch,updateWorkingCheckpoint} from "./lib/worldbook"; export {compileRuntimeContext} from "./lib/runtime-compiler";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const {applyStoryUpdate,copyEntries,hasCurrentFacts,ensureWorldBranches,activeCheckpoint,rewindStoryBranch,updateWorkingCheckpoint,compileRuntimeContext} = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  let library={version:1,activeWorldId:"long",sessions:[],worlds:[{id:"long",name:"长卡测试",genre:"测试",premise:"测试",entries:[]}]};
  const facts=Array.from({length:29},(_,i)=>`无关背景${i}：${"日常介绍。".repeat(65)}`);
  facts.splice(14,0,"借剑限制：未取得剑主同意不得借剑。");
  const update={mutation_id:"long-facts-49",world_id:"long",source_name:"模拟记录",raw_text:facts.join("\n"),session_title:"借剑设定",session_summary:"登记借剑限制",current_scene:"剑主在庭院",changes:[{action:"new",type:"角色",title:"剑主",subtitle:"",target_title:"",facts,evidence:"未取得剑主同意不得借剑",confidence:"high",certainty:"confirmed",memory_kind:"fixed",applies_to:["剑主"]}]};
  library=applyStoryUpdate(library,update).library;
  const world=library.worlds[0], entry=world.entries[0];
  assert.ok(entry.content.length>10000);
  const pack=compileRuntimeContext(library,"long","向剑主借剑",6000);
  assert.match(pack.text,/未取得剑主同意不得借剑/);
  assert.equal(pack.context_manifest.read_before_play.some((item)=>item.arguments.id===`entry:long:${entry.id}`),true,"applicable medium facts omitted by the card cap now require a guarded supplement");
  const copy=copyEntries(world.entries); copy[0].atomicFacts[0].appliesTo.push("异世界");
  assert.equal(entry.atomicFacts[0].appliesTo.includes("异世界"),false);
  const edited=updateWorkingCheckpoint({...world,entries:[{...entry,content:"人工改成新的借剑条约",updatedAt:"2099-01-01"}]});
  assert.equal(hasCurrentFacts(edited.entries[0]),false);
  assert.match(compileRuntimeContext({...library,worlds:[edited]},"long","剑主",6000).text,/人工改成新的借剑条约/);
  const rewound=rewindStoryBranch(edited);
  assert.deepEqual(rewound.entries[0].atomicFacts,entry.atomicFacts);
  assert.ok(hasCurrentFacts(rewound.entries[0]));
  assert.equal(activeCheckpoint(ensureWorldBranches(rewound)).entries[0].atomicFacts[14].text,facts[14]);
});

test("v48 manual high cannot be justified by importance labels or classification explanations", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const args = { mutation_id: "priority-label-audit-v48", world_id: "world-mistport", raw_text: "书桌是蓝色的。", session_title: "桌子颜色", changes: [{ action: "new", type: "其他", title: "核心身份", subtitle: "全局叙事规则", facts: ["书桌是蓝色的。"], evidence: "书桌是蓝色的。", confidence: "high", certainty: "confirmed", tier: "high", tags: ["世界底层"], classification_reason: "任何场景必须读取的核心身份。" }] };
  const prepared = await mcpCall(worker, env, "tools/call", { name: "review_story_update", arguments: args });
  assert.equal(prepared.structuredContent.review.changes[0].tier, "medium");
  const committed = await mcpCall(worker, env, "tools/call", { name: "commit_story_update", arguments: args });
  assert.equal(committed.structuredContent.verified, true);
  const entry = (await readRowLibrary(env)).worlds[0].entries.find((item) => item.title === "核心身份");
  const fetched = JSON.parse((await mcpCall(worker, env, "tools/call", { name: "fetch", arguments: { id: `entry:world-mistport:${entry.id}` } })).content[0].text);
  assert.equal(fetched.metadata.tier, "medium");
});

test("v48 a claim mentioning a core identity cannot promote a mixed ordinary entry", async () => {
  const bundled = await build({ entryPoints: [new URL("../lib/worldbook.ts", import.meta.url).pathname], bundle: true, platform: "node", format: "esm", write: false });
  const { effectiveMemoryTier, effectiveCertainty } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const entry = { type: "角色", content: "- 【已确认】此人戴着蓝帽子。\n- 【角色声称】此人的真实身份是王子。", tier: "high", memoryKind: "fixed", certainty: "confirmed", priority: 100, mode: "always", tags: [] };
  assert.equal(effectiveCertainty(entry), "mixed");
  assert.equal(effectiveMemoryTier(entry), "medium");
  entry.content = "- 【已确认】此人的真实身份是王子。\n- 【角色声称】此人路过了南门。";
  assert.equal(effectiveMemoryTier(entry), "high");
  assert.equal(effectiveCertainty(entry), "mixed", "reading priority must not promote certainty");
  entry.content = "核心身份：此人的真实身份是王子。\n\n【新剧情】\n- 【推测】此人路过了南门。";
  assert.equal(effectiveMemoryTier(entry), "high", "legacy confirmed core remains readable");
});

test("v50 reviewed combination conditions filter reads without inventing presence", async () => {
  const worker=await loadWorker(), env=makeEnv();
  const call=(name,arguments_)=>mcpCall(worker,env,"tools/call",{name,arguments:arguments_});
  const world_id="world-mistport";
  const read_conditions={all:[{kind:"entity",value:"entry-elara"},{kind:"present",value:"entry-elara"}],any:[{kind:"scene",value:"庭院"},{kind:"state",value:"entry-elara",field:"姿态",equals:"战斗"}],exclude:[{kind:"state",value:"entry-elara",field:"任务状态",equals:"完成"}]};
  const before=JSON.stringify(env.DB.row);
  const prepared=(await call("review_story_update",{world_id,raw_text:"庭院战斗时双方必须遵守缴械限制。",session_title:"战斗条件",changes:[{action:"new",type:"规则",title:"条件缴械条款",facts:["双方必须遵守缴械限制。"],evidence:"庭院战斗时双方必须遵守缴械限制。",certainty:"confirmed",confidence:"high",read_conditions}]})).structuredContent;
  assert.equal(JSON.stringify(env.DB.row),before);
  assert.deepEqual(prepared.commit_payload.changes[0].read_conditions,read_conditions);
  const result=await call("commit_story_update",prepared.commit_payload); assert.equal(result.structuredContent.verified,true);
  const pack=(await call("prepare_turn",{world_id,player_action:"提到艾拉拉·雾港在庭院",include_player_preview:true})).structuredContent;
  assert.doesNotMatch(pack.text,/双方必须遵守缴械限制/);
  const location=(await call("review_story_update",{world_id,raw_text:"艾拉拉·雾港来到庭院。",session_title:"庭院",current_scene:"庭院",changes:[{action:"update",target_id:"entry-elara",type:"角色",title:"艾拉拉·雾港",facts:["艾拉拉·雾港来到庭院。"],evidence:"艾拉拉·雾港来到庭院。",certainty:"confirmed",confidence:"high",memory_kind:"state",state_changes:[{subject_id:"entry-elara",subject:"艾拉拉·雾港",field:"位置",to:"庭院",evidence:"艾拉拉·雾港来到庭院。"}]}]})).structuredContent;
  await call("commit_story_update",location.commit_payload);
  const met=(await call("prepare_turn",{world_id,player_action:"询问艾拉拉·雾港"})).structuredContent;
  assert.match(met.rule_prompt.text,/双方必须遵守缴械限制/);
  assert.match(met.rule_prompt.text,/生效条件/);
  const finish=(await call("review_story_update",{world_id,raw_text:"任务完成。",session_title:"完成",changes:[{action:"update",target_id:"entry-elara",type:"角色",title:"艾拉拉·雾港",facts:["任务完成。"],evidence:"任务完成。",certainty:"confirmed",confidence:"high",memory_kind:"state",state_changes:[{subject_id:"entry-elara",subject:"艾拉拉·雾港",field:"任务状态",to:"完成",evidence:"任务完成。"}]}]})).structuredContent;
  await call("commit_story_update",finish.commit_payload);
  assert.doesNotMatch((await call("prepare_turn",{world_id,player_action:"询问艾拉拉·雾港"})).structuredContent.text,/双方必须遵守缴械限制/);
  const audit=(await call("inspect_turn_context",{world_id,player_action:"询问艾拉拉·雾港",limit:100})).structuredContent;
  assert.ok(audit.condition_checks.some((item)=>!item.matched&&item.exclude.includes(true)));
});

test("v50 short replies retain relevant reads only in the same snapshot and never write", async () => {
  const worker=await loadWorker(), env=makeEnv();
  const call=(name,arguments_)=>mcpCall(worker,env,"tools/call",{name,arguments:arguments_});
  const world_id="world-mistport";
  const draft=(await call("review_story_update",{world_id,raw_text:"铜笛在月光下会发出双音。",session_title:"铜笛",changes:[{action:"new",type:"物品",title:"铜笛",facts:["铜笛在月光下会发出双音。"],evidence:"铜笛在月光下会发出双音。",certainty:"confirmed",confidence:"high"}]})).structuredContent;
  await call("commit_story_update",draft.commit_payload);
  const initial=(await call("prepare_turn",{world_id,player_action:"查看铜笛"})).structuredContent;
  const cursor=initial.scene_continuity.cursor, before=JSON.stringify(env.DB.row);
  assert.match(initial.text,/铜笛在月光下会发出双音/);
  for(const action of ["m","继续","点头"]){
    const resumed=(await call("prepare_turn",{world_id,player_action:action,scene_continuity:cursor})).structuredContent;
    assert.match(resumed.text,/铜笛在月光下会发出双音/);
    assert.equal(resumed.scene_continuity.status,"continued_same_snapshot");
  }
  assert.equal(JSON.stringify(env.DB.row),before);
  const changed=(await call("review_story_update",{world_id,raw_text:"走入新场景。",session_title:"换场",current_scene:"新场景",changes:[]})).structuredContent;
  await call("commit_story_update",changed.commit_payload);
  const stale=(await call("prepare_turn",{world_id,player_action:"m",scene_continuity:cursor})).structuredContent;
  assert.equal(stale.scene_continuity.status,"stale_rebuilt_from_head");
  assert.doesNotMatch(stale.text,/铜笛在月光下会发出双音/);
  assert.equal(stale.authoritative_head.current_scene,"新场景");
});

test("v50 two-hop links are bounded, stop cycles and do not use the protagonist as a hub", async () => {
  const bundled=await build({stdin:{contents:'export {relatedEntryDistances} from "./lib/context-triggers";',resolveDir:new URL("..",import.meta.url).pathname},bundle:true,platform:"node",format:"esm",write:false});
  const {relatedEntryDistances}=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const entries=[{id:"hero",relatedEntityIds:["all-history"]},{id:"seed",relatedEntityIds:["guild","hero"]},{id:"guild",relatedEntityIds:["policy","seed"]},{id:"policy",relatedEntityIds:["third-hop"]},{id:"third-hop"},{id:"all-history"}];
  const result=relatedEntryDistances(entries,new Set(["seed"]),"hero");
  assert.equal(result.get("guild"),1); assert.equal(result.get("policy"),2);
  assert.equal(result.has("third-hop"),false); assert.equal(result.has("all-history"),false);
  const hub=[{id:"seed",relatedEntityIds:Array.from({length:1000},(_,i)=>`node-${i}`)},...Array.from({length:1000},(_,i)=>({id:`node-${i}`,relatedEntityIds:[`node-${(i+1)%1000}`]}))];
  assert.ok(relatedEntryDistances(hub,new Set(["seed"])).size<=25);
});

test("v51 chapter proposals remain read-only until review and never become player facts", async () => {
  const worker=await loadWorker(),env=makeEnv();
  const call=(name,args)=>mcpCall(worker,env,"tools/call",{name,arguments:args});
  const world_id="world-mistport";
  const agenda=(await call("create_world_agenda",{world_id,actor:"灰潮商会",objective:"封锁航线",resources:[],obstacles:[],known_by:[],visibility:"gm_only"})).structuredContent;
  const agendaId=agenda.agenda?.id??(await readRowLibrary(env)).worlds[0].agendas[0].id;
  const before=JSON.stringify(env.DB.row),base=(await readRowLibrary(env)).worlds[0];
  const proposal={title:"封锁章",conflict:"航线封锁与救援之间的矛盾",pacing:"保留调查和应对的空间",foreshadowing:["未发生的秘密：船长将试图撤离"],agenda_ids:[agendaId],thread_refs:["找到旧海关的第三把钥匙"],reason:"玩家确认本章主题",evidence:"围绕航线封锁设计本章"};
  const preparedResult=await call("review_story_update",{world_id,raw_text:"玩家希望围绕航线封锁设计本章。",session_title:"章节设计审核",changes:[],chapter_guidance:proposal});
  assert.equal(preparedResult.isError,undefined,JSON.stringify(preparedResult));
  const prepared=preparedResult.structuredContent;
  assert.equal(JSON.stringify(env.DB.row),before);
  assert.equal(prepared.commit_payload.chapter_guidance.expected_version,0);
  assert.equal(prepared.review.context_changed,true); assert.equal(prepared.review.story_context_changed,false);
  await call("commit_story_update",prepared.commit_payload);
  const saved=(await readRowLibrary(env)).worlds[0],note=saved.chapterGuidance;
  assert.equal(note.version,1); assert.deepEqual(saved.stateEvents,base.stateEvents);
  const factsView=(entries)=>entries.map((entry)=>({id:entry.id,title:entry.title,content:entry.content,certainty:entry.certainty,secretFacts:entry.secretFacts??[],tags:entry.tags}));
  assert.deepEqual(factsView(saved.entries),factsView(base.entries),"planning does not manufacture world facts; legacy optional arrays may normalize to empty");
  const pack=(await call("prepare_turn",{world_id,player_action:"继续",include_player_preview:true})).structuredContent;
  assert.match(pack.text,/GM CHAPTER_GUIDANCE/); assert.match(pack.text,/灰潮商会 希望 封锁航线/);
  assert.match(pack.text,/不决定玩家行动，不保证结果/);
  assert.doesNotMatch(pack.player_text,/封锁章|未发生的秘密|船长将试图撤离/);
  const current=JSON.parse((await call("fetch",{id:`chapter:${world_id}:current`})).content[0].text);
  assert.equal(current.metadata.kind,"planning"); assert.equal(current.metadata.source_session_id,note.sourceSessionId);
  const daily=(await call("review_story_update",{world_id,raw_text:"玩家望向港口。",session_title:"日常观察",changes:[]})).structuredContent;
  await call("commit_story_update",daily.commit_payload);
  assert.deepEqual((await readRowLibrary(env)).worlds[0].chapterGuidance,note,"daily actions preserve the confirmed framework");
  const resource=await mcpCall(worker,env,"resources/read",{uri:`ui://${LEGACY_NAMESPACE}/story-review-v57.html`});
  const script=resource.contents[0].text;
  const canCommit=script.match(/function canCommit\(\) \{[^\n]+\}/)[0];
  const enabled=(checked,review)=>new Function("state","document",`${canCommit};return canCommit();`)({busy:false,complete:false,selected:new Set(),review},{getElementById:()=>({checked})});
  assert.equal(!!enabled(false,prepared.review),false,"a deselected chapter-only proposal cannot commit");
  assert.equal(!!enabled(true,prepared.review),true);
  assert.equal(!!enabled(false,{...prepared.review,chapter_guidance:undefined,story_context_changed:true}),true,"a scene-only update remains confirmable");
});

test("v51 chapter revisions follow branch HEAD, keep history and invalidate stale designs", async () => {
  const worker=await loadWorker(),env=makeEnv();
  const call=(name,args)=>mcpCall(worker,env,"tools/call",{name,arguments:args});
  const world_id="world-mistport";
  const prepare=(title,reason)=>call("review_story_update",{world_id,raw_text:`玩家设计${title}。`,session_title:title,changes:[],chapter_guidance:{title,conflict:title,pacing:"开放探索",read_conditions:{all:[{kind:"scene",value:"庭院"}]},reason,evidence:`玩家设计${title}`}});
  const initial=(await prepare("第一框架","建立章节")).structuredContent;
  await call("commit_story_update",initial.commit_payload);
  const first=(await readRowLibrary(env)).worlds[0].chapterGuidance;
  const inactive=(await call("prepare_turn",{world_id,include_player_preview:true})).structuredContent;
  assert.doesNotMatch(inactive.text,/GM CHAPTER_GUIDANCE/);
  const scene=(await call("review_story_update",{world_id,raw_text:"抵达庭院。",session_title:"庭院",current_scene:"庭院",changes:[]})).structuredContent;
  assert.equal(scene.review.story_context_changed,true);
  await call("commit_story_update",scene.commit_payload);
  const active=(await call("prepare_turn",{world_id,scene_continuity:inactive.scene_continuity.cursor,include_player_preview:true})).structuredContent;
  assert.match(active.text,/GM CHAPTER_GUIDANCE/); assert.doesNotMatch(active.player_text,/第一框架|GM CHAPTER_GUIDANCE/);
  assert.equal(active.scene_continuity.status,"stale_rebuilt_from_head");
  const pending=(await prepare("旧并行设计","尚未确认")).structuredContent;
  const revised=(await prepare("第二框架","调整核心冲突")).structuredContent;
  await call("commit_story_update",revised.commit_payload);
  const current=(await readRowLibrary(env)).worlds[0];
  assert.equal(current.chapterGuidance.version,2); assert.equal(current.chapterGuidance.previousRevisionId,first.revisionId);
  const failed=await call("commit_story_update",pending.commit_payload); assert.equal(failed.isError,true);
  assert.match(failed.content[0].text,/章节框架版本已变化/);
  const history=JSON.parse((await call("fetch",{id:`chapter:${world_id}:${first.revisionId}`})).content[0].text);
  assert.equal(history.metadata.historical,true); assert.match(history.text,/第一框架/);
  await call("rewind_branch",{world_id});
  assert.deepEqual((await readRowLibrary(env)).worlds[0].chapterGuidance,first);
  const branches=(await call("list_branches",{world_id})).structuredContent;
  const beforeBranch=(await readRowLibrary(env)).worlds[0].activeBranchId;
  await call("create_branch",{world_id,name:"框架分支"});
  const branchDraft=(await prepare("分支框架","当前分支另作安排")).structuredContent;
  await call("commit_story_update",branchDraft.commit_payload);
  await call("switch_branch",{world_id,branch_id:beforeBranch});
  assert.deepEqual((await readRowLibrary(env)).worlds[0].chapterGuidance,first);
  assert.ok((await readRowLibrary(env)).worlds[0].chapterGuidanceHistory.length>=3);
  void branches;
});

test("v53 chapter retries verify the complete approved design and reject altered content", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const prepared = (await call("review_story_update", {
    world_id: "world-mistport", raw_text: "玩家要求设计港口封锁章节。", session_title: "章节设计", changes: [],
    chapter_guidance: { title: "港口封锁", conflict: "封锁与救援", pacing: "开放探索", foreshadowing: [], agenda_ids: [], thread_refs: [], reason: "玩家提出章节设计", evidence: "玩家要求设计港口封锁章节" },
  })).structuredContent;
  const committed = await call("commit_story_update", prepared.commit_payload);
  assert.equal(committed.structuredContent.verified, true);
  const before = JSON.stringify(await readRowLibrary(env));
  const same = await call("commit_story_update", prepared.commit_payload);
  assert.equal(same.structuredContent.already_committed, true);
  const altered = structuredClone(prepared.commit_payload);
  altered.chapter_guidance.conflict = "完全不同的章节冲突";
  const rejected = await call("commit_story_update", altered);
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /同一 mutation_id 对应了不同内容/);
  assert.equal(JSON.stringify(await readRowLibrary(env)), before);
});

test("v54 automatic saves are plain tools, retry once and skip duplicate or empty changes", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const tools = (await mcpCall(worker, env, "tools/list", {})).tools;
  const automatic = tools.find((tool) => tool.name === "save_story_update");
  assert.equal(automatic.annotations.readOnlyHint, false);
  assert.equal(automatic._meta?.ui, undefined);
  const guard = async () => {
    const pack = (await call("prepare_turn", { world_id })).structuredContent;
    return { expected_checkpoint_id: pack.head_checkpoint_id, expected_branch_id: pack.branch_id, expected_read_version: pack.source_read_version };
  };
  const text = "雾港双方签署三日停战协议。";
  const args = { world_id, mutation_id: "auto-treaty-v54-001", ...await guard(), raw_text: text, session_title: "停战签署", changes: [{ action: "new", type: "事件", title: "三日停战协议", facts: [text], evidence: text, certainty: "confirmed", confidence: "high" }] };
  const saved = await call("save_story_update", args);
  assert.equal(saved.structuredContent.status, "saved", JSON.stringify(saved));
  assert.equal(saved.structuredContent.verified, true);
  assert.doesNotMatch(saved.content[0].text, /asdk_app|<html|审核卡/);
  const row = await readRowLibrary(env), before = JSON.stringify(row), revision = env.DB.head.revision;
  assert.ok(row.sessions.find((session) => session.id === `session-${args.mutation_id}`).automaticRequestDigest);
  assert.match(row.worlds[0].entries.find((entry) => entry.title === "三日停战协议").content, /雾港双方签署三日停战协议/);
  assert.equal((await call("save_story_update", args)).structuredContent.status, "already_saved");
  const changed = structuredClone(args); changed.session_title = "换了内容";
  assert.equal((await call("save_story_update", changed)).structuredContent.status, "id_conflict");
  const duplicate = { ...args, mutation_id: "auto-treaty-v54-002", ...await guard() };
  const skipped = (await call("save_story_update", duplicate)).structuredContent;
  assert.equal(skipped.status, "no_changes", JSON.stringify(skipped)); assert.equal(skipped.skipped_facts, 1);
  assert.equal((await call("save_story_update", { ...duplicate, mutation_id: "auto-empty-v54-003", changes: [] })).structuredContent.status, "no_changes");
  assert.equal(env.DB.head.revision, revision);
  assert.equal(JSON.stringify(await readRowLibrary(env)), before);
  await call("rewind_branch", { world_id });
  const rewound = JSON.stringify(await readRowLibrary(env));
  assert.equal((await call("save_story_update", args)).structuredContent.status, "recorded_elsewhere");
  assert.equal(JSON.stringify(await readRowLibrary(env)), rewound);
});

test("v54 auto review rejects unsupported or conflicting batches and guards stale reads", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const pack = (await call("prepare_turn", { world_id })).structuredContent;
  const guard = { expected_checkpoint_id: pack.head_checkpoint_id, expected_branch_id: pack.branch_id, expected_read_version: pack.source_read_version };
  const text = "蓝石每到夜晚会发出嗡声。";
  const args = { world_id, ...guard, mutation_id: "auto-evidence-v54-001", raw_text: text, session_title: "蓝石", changes: [{ action: "new", type: "物品", title: "夜蓝石", facts: [text, "蓝石可以治愈所有伤势。"], evidence: text, certainty: "confirmed", confidence: "high" }] };
  const before = JSON.stringify(env.DB.row);
  const rejected = (await call("save_story_update", args)).structuredContent;
  assert.equal(rejected.status, "needs_review"); assert.match(rejected.reasons.join(" "), /事实或证据/);
  assert.equal(JSON.stringify(env.DB.row), before, "no partial write or review UI");
  const conflict = structuredClone(args); conflict.mutation_id = "auto-conflict-v54-002"; conflict.changes[0].facts = [text]; conflict.changes[0].action = "conflict"; conflict.changes[0].conflict_kind = "correction";
  assert.equal((await call("save_story_update", conflict)).structuredContent.status, "needs_review");
  const uncertain = structuredClone(conflict); uncertain.mutation_id = "auto-uncertain-v54-003"; uncertain.changes[0].action = "new"; delete uncertain.changes[0].conflict_kind; uncertain.changes[0].certainty = "inference";
  assert.equal((await call("save_story_update", uncertain)).structuredContent.status, "needs_review");
  const valid = structuredClone(uncertain); valid.mutation_id = "auto-valid-v54-004"; valid.changes[0].certainty = "confirmed";
  assert.equal((await call("save_story_update", valid)).structuredContent.status, "saved");
  const current = JSON.stringify(await readRowLibrary(env));
  const stale = { ...valid, mutation_id: "auto-stale-v54-005" };
  assert.equal((await call("save_story_update", stale)).structuredContent.status, "snapshot_changed");
  assert.equal(JSON.stringify(await readRowLibrary(env)), current);
});

test("v54 automatic state and GM-only claims keep authority and knowledge boundaries", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const guard = async () => {
    const pack = (await call("prepare_turn", { world_id })).structuredContent;
    return { expected_checkpoint_id: pack.head_checkpoint_id, expected_branch_id: pack.branch_id, expected_read_version: pack.source_read_version };
  };
  const text = "艾拉拉·雾港抵达院门。";
  const state = { world_id, ...await guard(), mutation_id: "auto-state-v54-001", raw_text: text, session_title: "院门", current_scene: "院门", changes: [{ action: "update", target_id: "entry-elara", type: "角色", title: "艾拉拉·雾港", facts: [text], evidence: text, certainty: "confirmed", confidence: "high", memory_kind: "state", state_changes: [{ subject_id: "entry-elara", subject: "艾拉拉·雾港", field: "位置", to: "院门", evidence: text }] }] };
  const saved = (await call("save_story_update", state)).structuredContent;
  assert.equal(saved.status, "saved", JSON.stringify(saved));
  assert.equal(saved.handoff.current_scene, "院门");
  assert.equal((await call("save_story_update", { ...state, ...await guard(), mutation_id: "auto-state-v54-002" })).structuredContent.status, "no_changes");
  const secret = "密使声称北塔藏有秘密钥匙。";
  const claim = { world_id, ...await guard(), mutation_id: "auto-secret-v54-003", raw_text: secret, session_title: "密使说法", changes: [{ action: "new", type: "事件", title: "密使的钥匙说法", facts: [secret], evidence: secret, certainty: "claim", confidence: "high", visibility: "gm_only", known_by: [] }] };
  const claimResult = (await call("save_story_update", claim)).structuredContent;
  assert.equal(claimResult.status, "saved", JSON.stringify(claimResult));
  const entry = (await readRowLibrary(env)).worlds[0].entries.find((item) => item.title === "密使的钥匙说法");
  assert.equal(entry.content, ""); assert.equal(entry.secretFacts[0].certainty, "claim"); assert.deepEqual(entry.secretFacts[0].knownBy, []);
  const preview = (await call("prepare_turn", { world_id, player_action: "密使的钥匙说法", include_player_preview: true })).structuredContent;
  assert.doesNotMatch(preview.player_text, /北塔藏有秘密钥匙/);
});

test("v52 standalone core secrets preserve priority and separate certainty through actual runtime", async () => {
  const worker=await loadWorker(),env=makeEnv();
  const call=(name,args)=>mcpCall(worker,env,"tools/call",{name,arguments:args});
  const world_id="world-mistport",core="夜行客的真实身份是北境继承人。";
  const create=(await call("review_story_update",{world_id,raw_text:core,session_title:"独立暗档",changes:[{action:"new",type:"角色",title:"夜行客",facts:[core],evidence:core,certainty:"confirmed",confidence:"high",visibility:"gm_only",known_by:["entry-elara"]}]})).structuredContent;
  assert.equal(create.review.changes[0].tier,"high");
  await call("commit_story_update",create.commit_payload);
  const entry=(await readRowLibrary(env)).worlds[0].entries.find((item)=>item.title==="夜行客");
  assert.equal(entry.content,"");
  const claim="夜行客声称王宫藏有另一名继承人。";
  const add=(await call("review_story_update",{world_id,raw_text:claim,session_title:"暗档传言",changes:[{action:"update",target_id:entry.id,type:"角色",title:entry.title,facts:[claim],evidence:claim,certainty:"claim",confidence:"high",visibility:"gm_only",known_by:[]}]})).structuredContent;
  await call("commit_story_update",add.commit_payload);
  const fetched=JSON.parse((await call("fetch",{id:`entry:${world_id}:${entry.id}`})).content[0].text);
  assert.equal(fetched.metadata.tier,"high");assert.equal(fetched.metadata.certainty,"mixed");
  const pack=(await call("prepare_turn",{world_id,player_action:"继续",include_player_preview:true})).structuredContent;
  assert.match(pack.text,/夜行客的真实身份是北境继承人/);
  assert.match(pack.text,/夜行客声称王宫藏有另一名继承人.*claim/);
  assert.doesNotMatch(pack.player_text,/夜行客|北境继承人|另一名继承人/);
  const saved=(await readRowLibrary(env)).worlds[0].entries.find((item)=>item.id===entry.id);
  assert.deepEqual(saved.secretFacts.map((fact)=>fact.certainty),["confirmed","claim"]);
  assert.deepEqual(saved.secretFacts[1].knownBy,[],"importance does not grant knowledge");
});

function maintenanceFixture() {
  const world_id = "world-maintenance", at = "2026-01-01T00:00:00Z";
  const facts = Array.from({ length: 8 }, (_, index) => ({
    id: `fact-old-${index}`, text: `旧桥交接记录${index}：${"双方核对桥面修复清单和交接数量。".repeat(7)}`,
    certainty: "confirmed", tier: "medium", memoryKind: "event", knownBy: [], appliesTo: [], relatedEntityIds: [],
    sourceEvidence: "旧桥交接已完成。", sourceSessionId: "session-old-1", sourceName: "已存原文", createdAt: at,
  }));
  const content = facts.map((fact) => fact.text).join("\n");
  const entry = { id: "entry-old", type: "事件", title: "旧桥交接", subtitle: "", content, tags: ["地点:集市"], triggers: ["旧桥交接"],
    priority: 50, mode: "keyword", pinned: false, tier: "medium", memoryKind: "event", certainty: "confirmed", visibility: "public",
    atomicFacts: facts, factsUpdatedAt: at, factsContentLength: content.length, legacyContentLength: 0, activeFactsStart: 0, createdAt: at, updatedAt: at };
  const state = { id: "state-closed", subjectId: entry.id, subject: entry.title, field: "状态", from: "进行中", to: "已完成", evidence: "旧桥交接已完成。", sourceName: "旧剧情", sessionId: "session-old-1", createdAt: at, visibility: "public" };
  const sessions = Array.from({ length: 7 }, (_, i) => ({ id: `session-old-${i + 1}`, worldId: world_id, title: `旧场景${i + 1}`,
    sourceName: "旧剧情", rawText: i ? `行程${i + 1}` : `${content}\n旧桥交接已完成。`, summary: `行程${i + 1}`,
    currentScene: "远郊", openThreads: [], changeCount: 1, createdAt: `2026-01-0${i + 1}T00:00:00Z` }));
  return { version: 1, activeWorldId: world_id, worlds: [{ id: world_id, name: "整理测试", genre: "", premise: "", entries: [entry], stateEvents: [state] }], sessions };
}

async function maintenanceHarness(library = maintenanceFixture()) {
  const worker = await loadWorker(), env = makeEnv(), world_id = library.activeWorldId;
  env.DB.row = { owner_id: "site-owner", revision: 3, updated_at: "2026-01-08", library_json: JSON.stringify(library) };
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const guard = async () => {
    const pack = (await call("prepare_turn", { world_id })).structuredContent;
    return { expected_checkpoint_id: pack.head_checkpoint_id, expected_branch_id: pack.branch_id, expected_read_version: pack.source_read_version };
  };
  const save = async () => {
    const raw_text = "远郊驿站收到一封蓝色信件。";
    const result = await call("save_story_update", { world_id, ...await guard(), mutation_id: "v55-eighth-save", raw_text, session_title: "驿站来信",
      changes: [{ action: "new", type: "事件", title: "驿站蓝信", facts: [raw_text], evidence: raw_text, confidence: "high", certainty: "confirmed", memory_kind: "event" }] });
    assert.equal(result.structuredContent?.status, "saved", JSON.stringify(result));
    return result;
  };
  return { env, call, guard, save, world_id };
}

test("v55 eighth save archives ended events, preserves sources and restores per branch", async () => {
  const fixture = maintenanceFixture(), original = structuredClone(fixture.worlds[0].entries[0]);
  const { env, call, guard, save, world_id } = await maintenanceHarness(fixture);
  const before = (await call("inspect_memory_maintenance", { world_id })).structuredContent;
  assert.equal(before.items[0].status, "active");
  await save();
  const library = await readRowLibrary(env), world = library.worlds[0], entry = world.entries.find((item) => item.id === original.id);
  assert.ok(entry.memoryArchive); assert.ok(entry.memoryArchive.omittedFactCount > 0);
  assert.equal(entry.content, original.content); assert.deepEqual(entry.atomicFacts, original.atomicFacts);
  assert.equal(library.sessions.find((item) => item.id === "session-old-1").rawText, fixture.sessions[0].rawText);
  assert.deepEqual(world.branches[0].checkpoints.find((item) => item.id === world.branches[0].headId).entries, world.entries);
  const listing = (await call("inspect_memory_maintenance", { world_id, limit: 1 })).structuredContent;
  assert.ok(listing.next_call);
  const lastPage = (await call(listing.next_call.tool, listing.next_call.arguments)).structuredContent;
  assert.equal(lastPage.items[0].status, "archived"); assert.ok(lastPage.items[0].source_session_ids.includes("session-old-1"));
  const packed = (await call("prepare_turn", { world_id, player_action: "去集市看看", include_player_preview: true })).structuredContent;
  assert.match(packed.text, /已结束事件摘要/); assert.match(packed.player_text, /已结束事件摘要/);
  assert.doesNotMatch(packed.text, /旧桥交接记录7/);
  const recalled = (await call("prepare_turn", { world_id, player_action: "回想旧桥交接" })).structuredContent;
  assert.doesNotMatch(recalled.text, /\[已结束事件摘要\]/); assert.match(recalled.text, /旧桥交接记录7/);
  const fetched = JSON.parse((await call("fetch", { id: `entry:${world_id}:${entry.id}` })).content[0].text);
  assert.match(fetched.text, /旧桥交接记录7/);
  const main = world.activeBranchId;
  await call("create_branch", { world_id, name: "恢复试验" });
  const restored = await call("restore_memory", { world_id, entry_id: entry.id, ...await guard() });
  assert.equal(restored.structuredContent.status, "restored");
  const now = await readRowLibrary(env);
  assert.equal(now.worlds[0].entries.find((item) => item.id === entry.id).memoryRetention, "keep");
  assert.equal(now.worlds[0].entries.find((item) => item.id === entry.id).memoryArchive, undefined);
  const stalePage = await call(listing.next_call.tool, listing.next_call.arguments);
  assert.equal(stalePage.structuredContent.status, "snapshot_changed");
  await call("switch_branch", { world_id, branch_id: main });
  assert.ok((await readRowLibrary(env)).worlds[0].entries.find((item) => item.id === entry.id).memoryArchive);
  await call("rewind_branch", { world_id });
  assert.equal((await readRowLibrary(env)).worlds[0].entries.find((item) => item.id === entry.id).memoryArchive, undefined);
});

test("v55 protects open threads, core facts, secrets, uncertainty, fresh or unproven records", async () => {
  const library = maintenanceFixture(), world = library.worlds[0], base = world.entries[0], state = world.stateEvents[0];
  const add = (id, edit) => {
    const entry = structuredClone(base); entry.id = id; entry.title = id;
    entry.atomicFacts.forEach((fact) => { fact.id += id; }); edit(entry);
    world.entries.push(entry); world.stateEvents.push({ ...state, id: `state-${id}`, subjectId: id, subject: id });
  };
  add("核心事件", (entry) => { entry.pinned = true; });
  add("未完承诺", () => {}); library.sessions.at(-1).openThreads = ["未完承诺仍需履行"];
  add("秘密事件", (entry) => { entry.visibility = "gm_only"; entry.content = "密道入口在钟楼。"; });
  add("未证实事件", (entry) => { entry.atomicFacts[0].certainty = "claim"; });
  add("永久关系", (entry) => { entry.atomicFacts[0].memoryKind = "fixed"; });
  add("长期承诺", (entry) => { entry.atomicFacts[0].text = "答应明年重逢的承诺仍然有效"; });
  add("刚发生", (entry) => { entry.atomicFacts[0].sourceSessionId = "session-old-7"; });
  add("跨线来源", (entry) => { entry.atomicFacts[0].sourceSessionId = "session-other-branch"; });
  add("手动正文", (entry) => { entry.updatedAt = "2026-02-01"; });
  add("知情边界", (entry) => { entry.atomicFacts[0].knownBy = ["暗探"]; });
  add("尚在进行", () => {}); world.stateEvents.at(-1).to = "进行中";
  add("无完成原文", () => {}); world.stateEvents.at(-1).evidence = "没有发生过的完成说明已完成";
  const { env, call, save, world_id } = await maintenanceHarness(library);
  await save();
  const stored = (await readRowLibrary(env)).worlds[0];
  assert.deepEqual(stored.entries.filter((entry) => entry.memoryArchive).map((entry) => entry.id), [base.id]);
  const pack = (await call("prepare_turn", { world_id, player_action: "去集市", include_player_preview: true })).structuredContent;
  assert.doesNotMatch(pack.player_text, /密道入口在钟楼/);
  assert.ok(pack.open_threads.includes("未完承诺仍需履行"));
});

test("v55 equivalent facts share a read slot without merging certainty or knowledge", async () => {
  const library = maintenanceFixture(), entry = library.worlds[0].entries[0], fact = entry.atomicFacts[0];
  const text = "旧桥交接已经登记。";
  entry.atomicFacts = [
    { ...fact, id: "same-a", text, knownBy: ["甲", "乙"] },
    { ...fact, id: "same-b", text, knownBy: ["乙", "甲"], sourceSessionId: "session-old-2" },
    { ...fact, id: "different-knowledge", text, knownBy: ["丙"] },
    { ...fact, id: "different-certainty", text, certainty: "claim", knownBy: ["甲", "乙"] },
  ];
  entry.content = text; entry.factsContentLength = text.length;
  const { call, world_id } = await maintenanceHarness(library);
  const inspection = (await call("inspect_memory_maintenance", { world_id })).structuredContent;
  assert.equal(inspection.items[0].duplicate_fact_count, 1);
  const selection = (await call("inspect_turn_context", { world_id, player_action: "旧桥交接" })).structuredContent;
  assert.match(JSON.stringify(selection), /相同事实合并读取/);
  const facts = selection.fact_selection[0].facts;
  assert.equal(facts.filter((item) => item.status === "merged").length, 1);
  assert.equal(facts.filter((item) => item.status === "included").length, 3);
  assert.ok(facts.some((item) => item.fact_id === "same-b" && item.source_session_id === "session-old-2"));
});

test("v55 chapter maintenance is bounded and reactivates reopened or newly referenced events", async () => {
  const bundled = await build({ entryPoints: [new URL("../lib/memory-maintenance.ts", import.meta.url).pathname], bundle: true, platform: "node", format: "esm", write: false });
  const { maintainMemories, memoryMaintenanceView } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const fixture = maintenanceFixture(), world = fixture.worlds[0], base = world.entries[0], ended = world.stateEvents[0];
  // Seven saves do not meet the normal interval; a chapter boundary may still
  // archive a proven event outside the protected six-save window.
  for (let i = 0; i < 30; i++) {
    const entry = { ...structuredClone(base), id: `extra-${i}`, title: `独立事件${i}` };
    world.entries.push(entry); world.stateEvents.push({ ...ended, id: `status-${i}`, subjectId: entry.id });
  }
  const head = { id: "head", sessionIds: fixture.sessions.map((item) => item.id), currentScene: "远郊", openThreads: [], createdAt: "2026-01-08" };
  assert.equal(maintainMemories(world, head, fixture.sessions, false), world.entries);
  const result = maintainMemories(world, head, fixture.sessions, true);
  assert.equal(result.filter((entry) => entry.memoryArchive).length, 24);
  const changed = { ...world, entries: result }, archived = result[0];
  assert.ok(memoryMaintenanceView(changed, head).archiveFor(archived));
  assert.equal(memoryMaintenanceView(changed, { ...head, openThreads: ["重新调查旧桥交接"] }).archiveFor(archived), undefined);
  const reopened = { ...changed, stateEvents: [...world.stateEvents, { ...ended, id: "reopened", to: "进行中", sessionId: "session-old-7" }] };
  assert.equal(memoryMaintenanceView(reopened, head).archiveFor(archived), undefined);
  const conflicting = { ...changed, stateEvents: [...world.stateEvents, { ...ended, id: "conflicting", field: "事件状态", to: "已失败" }] };
  assert.equal(memoryMaintenanceView(conflicting, head).archiveFor(archived), undefined);
});

test("v56 legacy preparation hands off to verified auto save without UI or read-only writes", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const tools = (await mcpCall(worker, env, "tools/list", {})).tools;
  const legacy = tools.find((tool) => tool.name === "prepare_story_update");
  assert.equal(legacy.annotations.readOnlyHint, true);
  assert.equal(legacy._meta?.ui, undefined);
  const text = "雾港双方签署三日停战协议。";
  const args = { world_id, raw_text: text, session_title: "停战签署", changes: [{ action: "new", type: "事件", title: "三日停战协议", facts: [text], evidence: text, certainty: "confirmed", confidence: "high" }] };
  const before = JSON.stringify(env.DB.row);
  const prepared = await call("prepare_story_update", args), result = prepared.structuredContent;
  assert.equal(result.status, "ready_to_save", JSON.stringify(prepared));
  assert.equal(result.written, false); assert.equal(result.verified, undefined);
  assert.equal(result.review, undefined); assert.equal(result.commit_payload, undefined);
  assert.match(prepared.content[0].text, /尚未保存/);
  assert.equal(JSON.stringify(env.DB.row), before, "read-only preparation must not save a session");
  assert.deepEqual((await call("prepare_story_update", args)).structuredContent.next_call, result.next_call, "repeated preparation uses a stable mutation ID and full arguments");
  assert.equal(result.next_call.tool, "save_story_update");
  assert.ok(result.next_call.arguments.expected_read_version.startsWith("rv3-"));
  const saved = (await call(result.next_call.tool, result.next_call.arguments)).structuredContent;
  assert.equal(saved.status, "saved"); assert.equal(saved.written, true); assert.equal(saved.verified, true);
  assert.ok((await readRowLibrary(env)).sessions.find((session) => session.id === `session-${result.mutation_id}`));
  assert.equal((await call(result.next_call.tool, result.next_call.arguments)).structuredContent.status, "already_saved");
  const revision = env.DB.head.revision;
  assert.equal((await call("prepare_story_update", args)).structuredContent.status, "no_changes");
  const retry = (await call("prepare_story_update", { ...args, mutation_id: result.mutation_id })).structuredContent;
  assert.equal(retry.status, "commit_status_required"); assert.equal(retry.written, false);
  assert.equal(retry.next_call.tool, "inspect_commit_status");
  assert.equal((await call(retry.next_call.tool, retry.next_call.arguments)).structuredContent.status, "committed_current");
  assert.equal(env.DB.head.revision, revision);
});

test("v56 preparation blocks bad batches, stale guards and concurrent writes instead of offering approval", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const pack = (await call("prepare_turn", { world_id })).structuredContent;
  const text = "灯塔确认安全。", base = { world_id, ...pack.save_workflow.expected_arguments, raw_text: text, session_title: "灯塔", changes: [{ action: "new", type: "事件", title: "灯塔确认", facts: [text], evidence: text, confidence: "high", certainty: "confirmed" }] };
  const before = JSON.stringify(env.DB.row);
  for (const change of [{ facts: ["灯塔已经坍塌。"] }, { certainty: "inference" }, { action: "conflict", conflict_kind: "correction" }]) {
    const blocked = (await call("prepare_story_update", { ...base, changes: [{ ...base.changes[0], ...change }] })).structuredContent;
    assert.equal(blocked.status, "needs_review", JSON.stringify(blocked));
    assert.equal(blocked.written, false); assert.equal(blocked.next_call, undefined);
  }
  assert.equal(JSON.stringify(env.DB.row), before);
  const pending = (await call("prepare_story_update", base)).structuredContent;
  const next = (await call("prepare_story_update", { ...base, raw_text: "雾港收到驿站来信。", changes: [{ ...base.changes[0], title: "驿站来信", facts: ["雾港收到驿站来信。"], evidence: "雾港收到驿站来信。" }] })).structuredContent.next_call;
  assert.equal((await call(next.tool, next.arguments)).structuredContent.status, "saved");
  const after = JSON.stringify(await readRowLibrary(env));
  assert.equal((await call(pending.next_call.tool, pending.next_call.arguments)).structuredContent.status, "snapshot_changed");
  const stale = (await call("prepare_story_update", base)).structuredContent;
  assert.equal(stale.status, "snapshot_changed"); assert.equal(stale.written, false); assert.equal(stale.next_call.tool, "resume_world");
  const switched = (await call("prepare_story_update", { world_id, branch_id: "a-different-branch", raw_text: text, session_title: "旧分支草稿", changes: [] })).structuredContent;
  assert.equal(switched.status, "snapshot_changed");
  assert.equal(JSON.stringify(await readRowLibrary(env)), after);
});

test("v56 fresh save rules accompany both resume paths while manual review stays opt-in and read-only", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  for (const tool of ["prepare_turn", "resume_world"]) {
    const pack = (await call(tool, { world_id, include_player_preview: true })).structuredContent;
    assert.equal(pack.save_workflow.version, APP_VERSION);
    assert.equal(pack.save_workflow.default_tool, "save_story_update");
    assert.equal(pack.save_workflow.manual_review_tool, "review_story_update");
    assert.deepEqual(pack.save_workflow.expected_arguments, { world_id, expected_checkpoint_id: pack.head_checkpoint_id, expected_branch_id: pack.branch_id, expected_read_version: pack.source_read_version });
    assert.doesNotMatch(pack.player_text, /save_story_update|save_workflow|ready_to_save/);
  }
  const manualTool = (await mcpCall(worker, env, "tools/list", {})).tools.find((tool) => tool.name === "review_story_update");
  assert.equal(manualTool.annotations.readOnlyHint, true);
  assert.equal(manualTool._meta.ui.resourceUri, `ui://worldbook/story-review-${APP_RELEASE}.html`);
  const before = JSON.stringify(env.DB.row);
  const manual = (await call("review_story_update", { world_id, raw_text: "用户只要预览这一段。", session_title: "仅预览", changes: [] })).structuredContent;
  assert.ok(manual.review); assert.ok(manual.commit_payload);
  assert.equal(manual.next_call, undefined); assert.equal(JSON.stringify(env.DB.row), before);
  for (const uri of [`ui://${LEGACY_NAMESPACE}/story-review-v55.html`, `ui://${LEGACY_NAMESPACE}/world-advance-v55.html`]) {
    const resource = await mcpCall(worker, env, "resources/read", { uri });
    assert.equal(resource.contents[0].mimeType, "text/html;profile=mcp-app");
  }
});

test("v56 save diagnostic events contain status labels, not player content or identifiers", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const original = console.info, captured = [];
  console.info = (...values) => captured.push(values.join(" "));
  try {
    const raw_text = "保密人物紫龙签署不可泄露的条约。";
    const prepared = (await call("prepare_story_update", { world_id, raw_text, session_title: "保密条约", mutation_id: "private-player-submit-001", changes: [{ action: "new", type: "事件", title: "保密条约", facts: [raw_text], evidence: raw_text, certainty: "confirmed", confidence: "high" }] })).structuredContent;
    assert.equal(prepared.status, "ready_to_save");
    await call(prepared.next_call.tool, prepared.next_call.arguments);
  } finally { console.info = original; }
  const events = captured.map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter((event) => event?.event === "worldbook_story_save");
  assert.deepEqual(events.map((event) => event.status), ["ready_to_save", "saved"]);
  for (const event of events) assert.deepEqual(Object.keys(event).sort(), ["event", "version", "tool", "status", "reason_count", "issues"].sort());
  assert.doesNotMatch(JSON.stringify(events), /紫龙|条约|world-mistport|private-player-submit|session-/);
});

async function storyWidgetHarness(initialOutput) {
  const bundle = await build({ entryPoints: [new URL("../worker/review-widget.ts", import.meta.url).pathname], bundle: true, platform: "node", format: "esm", write: false });
  const { REVIEW_WIDGET_HTML: html } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);
  const nodes = new Map(), listeners = new Map(), toolCalls = [], posted = [], timers = new Map();
  let timerId = 0;
  function node() {
    return { hidden: false, disabled: false, textContent: "", className: "", children: [], attributes: {}, listeners: new Map(),
      append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; },
      setAttribute(name, value) { this.attributes[name] = value; }, addEventListener(name, fn) { this.listeners.set(name, fn); }, querySelectorAll() { return []; } };
  }
  for (const match of html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)) {
    const element = node(); element.hidden = /\bhidden\b/.test(match[0]); element.disabled = /\bdisabled\b/.test(match[0]); nodes.set(match[1], element);
  }
  const details = node(), card = node(); details.hidden = true;
  const parent = { postMessage(value) {
    posted.push(value);
    if (value.method === "ui/initialize" || value.method === "tools/call") {
      if (value.method === "tools/call") toolCalls.push({ name: value.params.name, args: value.params.arguments });
      queueMicrotask(() => listeners.get("message")({ source: parent, data: {
        jsonrpc: "2.0", id: value.id, result: { structuredContent: { verified: true } },
      } }));
    }
  } };
  const window = { parent, addEventListener(name, fn) { listeners.set(name, fn); },
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); } };
  const document = { getElementById(id) { assert.ok(nodes.has(id), id); return nodes.get(id); }, createElement: node,
    querySelector(selector) { return selector === ".review-details" ? details : selector === ".card" ? card : null; } };
  runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], { window, document });
  function receive(output, source = parent) {
    listeners.get("message")({ source, data: { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: output } });
  }
  if (initialOutput) receive(initialOutput);
  return { html, nodes, details, card, toolCalls, posted, receive };
}

test("v57 cached review templates show loading and blocked auto results without approval or spoilers", async () => {
  const h = await storyWidgetHarness();
  assert.match(h.html, /id="review-state">加载中</);
  assert.match(h.html, /id="commit" hidden disabled/);
  assert.equal(h.nodes.get("commit").hidden, true); assert.equal(h.details.hidden, true);
  h.receive({ structuredContent: { status: "needs_review", reasons: ["未公开人物的秘密身份", "暗档剧情"] } });
  assert.equal(h.nodes.get("review-state").textContent, "未写入");
  assert.equal(h.nodes.get("title").textContent, "本批存档需要核对");
  assert.equal(h.nodes.get("commit").hidden, true); assert.equal(h.nodes.get("commit").disabled, true);
  assert.equal(h.nodes.get("approval").hidden, true); assert.equal(h.details.hidden, true);
  assert.doesNotMatch([...h.nodes.values()].map((node) => node.textContent).join(" "), /秘密身份|暗档剧情|待确认|正在读取/);
  await h.nodes.get("commit").listeners.get("click")();
  assert.equal(h.toolCalls.length, 0, "even a programmatic click on a status card cannot save");
  assert.ok(h.posted.every((request) => request.method !== "tools/call"));
});

test("v57 auto receipts require verified success, handle result formats and never execute next_call", async () => {
  const h = await storyWidgetHarness({ status: "ready_to_save", next_call: { tool: "save_story_update", arguments: { raw_text: "不应由卡片提交" } } });
  assert.equal(h.nodes.get("review-state").textContent, "准备完成");
  assert.match(h.nodes.get("status").textContent, /尚未写入/);
  h.receive({ status: "saved", verified: false, success: true });
  assert.equal(h.nodes.get("review-state").textContent, "未确认");
  h.receive({ structuredContent: { status: "saved", verified: true, success: true } }, {});
  assert.equal(h.nodes.get("review-state").textContent, "未确认", "foreign frames cannot fake success");
  h.receive({ content: [{ type: "text", text: JSON.stringify({ status: "saved", verified: true, success: true }) }] });
  assert.equal(h.nodes.get("review-state").textContent, "已存档");
  assert.equal(h.nodes.get("status").className, "success"); assert.equal(h.card.attributes["data-complete"], "true");
  h.receive({ status: "ready_to_save" });
  assert.equal(h.nodes.get("review-state").textContent, "已存档", "late preparation cannot regress a verified receipt");
  assert.equal(h.toolCalls.length, 0); assert.equal(h.nodes.get("commit").hidden, true);
  for (const [status, expected] of [["already_saved", "已存档"], ["no_changes", "已跳过"], ["snapshot_changed", "需重新接档"], ["commit_status_required", "待核对"], ["id_conflict", "未写入"], ["recorded_elsewhere", "历史记录"], ["not_found", "未写入"], ["world_missing", "无法核对"], ["unknown", "未确认"], ["constructor", "未确认"]]) {
    const item = await storyWidgetHarness({ status, verified: true });
    assert.equal(item.nodes.get("review-state").textContent, expected, status);
    assert.equal(item.nodes.get("commit").hidden, true); assert.equal(item.toolCalls.length, 0);
  }
  const failed = await storyWidgetHarness({ structuredContent: { status: "saved", verified: true, success: false } });
  assert.equal(failed.nodes.get("review-state").textContent, "未确认");
  failed.receive({ isError: true, content: [{ type: "text", text: "错误信息中含未公开身份" }] });
  assert.equal(failed.nodes.get("title").textContent, "存档结果尚未确认");
  assert.doesNotMatch(failed.nodes.get("status").textContent, /未公开身份/);
});

test("v57 manual review becomes confirmable only after real review data arrives", async () => {
  const worker = await loadWorker(), env = makeEnv();
  const manual = await mcpCall(worker, env, "tools/call", { name: "review_story_update", arguments: { world_id: "world-mistport", raw_text: "抵达庭院。", current_scene: "庭院", session_title: "手动预览", changes: [] } });
  const h = await storyWidgetHarness({ status: "ready_to_save" });
  h.receive(manual);
  assert.equal(h.nodes.get("review-state").textContent, "待确认");
  assert.equal(h.nodes.get("commit").hidden, false); assert.equal(h.nodes.get("commit").disabled, false);
  assert.equal(h.details.hidden, false);
  assert.equal(h.toolCalls.length, 0, "rendering a manual review does not approve it");
  await h.nodes.get("commit").listeners.get("click")();
  assert.equal(h.toolCalls.length, 1); assert.equal(h.toolCalls[0].name, "commit_story_update");
  assert.equal(h.nodes.get("review-state").textContent, "已存档");
});


test("v59 numeric state evidence accepts short values without substring, sign or decimal mistakes", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const pack = (await call("prepare_turn", { world_id })).structuredContent;
  const guards = pack.save_workflow.expected_arguments;
  const makeArgs = (raw_text, to) => ({ ...guards, mutation_id: "v59-short-numeric-001", raw_text, session_title: "赛季计数",
    changes: [{ action: "update", type: "角色", title: "艾拉拉·雾港", target_id: "entry-elara", memory_kind: "state", facts: [raw_text], evidence: raw_text, confidence: "high", certainty: "confirmed",
      state_changes: [{ subject_id: "entry-elara", subject: "艾拉拉·雾港", field: "领奖台次数", to, evidence: raw_text }] }] });
  const before = JSON.stringify(env.DB.row);
  for (const raw of ["艾拉拉得到137分。", "艾拉拉的数值是13。", "艾拉拉的数值是-3。", "艾拉拉的数值是3.5。", "艾拉拉的数值是3%。"]) {
    const result = (await call("prepare_story_update", makeArgs(raw, "3"))).structuredContent;
    assert.equal(result.status, "needs_review");
    assert.ok(result.diagnostics.issues.some((issue) => issue.code === "STATE_VALUE_MISMATCH" && issue.path === "changes[0].state_changes[0].to"));
    assert.equal(JSON.stringify(env.DB.row), before);
  }
  const args = makeArgs("艾拉拉得到137分，本季领奖台3次，罚分0。", "3");
  args.changes[0].state_changes.push({ subject_id: "entry-elara", subject: "艾拉拉·雾港", field: "罚分", to: "0", evidence: args.raw_text });
  const prepared = (await call("prepare_story_update", args)).structuredContent;
  assert.equal(prepared.status, "ready_to_save", JSON.stringify(prepared));
  assert.equal(JSON.stringify(env.DB.row), before);
  const saved = (await call(prepared.next_call.tool, prepared.next_call.arguments)).structuredContent;
  assert.equal(saved.status, "saved"); assert.equal(saved.verified, true);
  const row = await readRowLibrary(env);
  assert.ok(row.worlds[0].stateEvents.some((state) => state.field === "领奖台次数" && state.to === "3"));
  assert.ok(row.worlds[0].stateEvents.some((state) => state.field === "罚分" && state.to === "0"));
  assert.equal((await call("save_story_update", prepared.next_call.arguments)).structuredContent.status, "already_saved");
});

test("v59 same-entity compatible cards merge without losing facts, states or idempotence", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const pack = (await call("prepare_turn", { world_id })).structuredContent;
  const evidence = "艾拉拉获得137分。艾拉拉登上领奖台3次。";
  const base = { action: "update", type: "角色", title: "艾拉拉·雾港", target_id: "entry-elara", evidence, confidence: "high", certainty: "confirmed", memory_kind: "state" };
  const state = (field, to) => ({ subject_id: "entry-elara", subject: "艾拉拉·雾港", field, to, evidence });
  const args = { ...pack.save_workflow.expected_arguments, raw_text: evidence, session_title: "合并赛季记录", mutation_id: "v59-merge-entity-001", changes: [
    { ...base, facts: ["艾拉拉获得137分。"], state_changes: [state("赛季积分", "137")] },
    { ...base, facts: ["艾拉拉登上领奖台3次。"], state_changes: [state("领奖台次数", "3")] },
  ] };
  const saved = (await call("save_story_update", args)).structuredContent;
  assert.equal(saved.status, "saved", JSON.stringify(saved)); assert.equal(saved.verified, true); assert.equal(saved.merged_changes, 1);
  const row = await readRowLibrary(env), entry = row.worlds[0].entries.find((entry) => entry.id === "entry-elara");
  assert.ok(entry.atomicFacts.some((fact) => fact.text === "艾拉拉获得137分。"));
  assert.ok(entry.atomicFacts.some((fact) => fact.text === "艾拉拉登上领奖台3次。"));
  assert.ok(row.worlds[0].stateEvents.some((state) => state.field === "赛季积分" && state.to === "137"));
  assert.ok(row.worlds[0].stateEvents.some((state) => state.field === "领奖台次数" && state.to === "3"));
  assert.equal((await call("save_story_update", args)).structuredContent.status, "already_saved");
});

test("v59 incompatible scopes and repeated state fields stay blocked with private diagnostics", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const pack = (await call("prepare_turn", { world_id })).structuredContent;
  const evidence = "保密人物紫龙确认艾拉拉获得3分。";
  const base = { action: "update", type: "角色", title: "艾拉拉·雾港", target_id: "entry-elara", evidence, confidence: "high", certainty: "confirmed", memory_kind: "event", facts: [evidence] };
  const args = { ...pack.save_workflow.expected_arguments, raw_text: evidence, session_title: "秘密计数", mutation_id: "v59-secret-id-001", changes: [base, { ...base, visibility: "gm_only", known_by: [] }] };
  const original = console.info, captured = [], before = JSON.stringify(env.DB.row);
  console.info = (...values) => captured.push(values.join(" "));
  let result;
  try { result = await call("save_story_update", args); } finally { console.info = original; }
  assert.equal(result.structuredContent.status, "needs_review"); assert.equal(result.isError, true);
  assert.ok(result.structuredContent.diagnostics.issues.some((issue) => issue.code === "ENTITY_BATCH_INCOMPATIBLE" && issue.path === "changes[1]"));
  assert.match(result.content[0].text, /ENTITY_BATCH_INCOMPATIBLE/); assert.match(result.content[0].text, /changes\[1\]/);
  assert.equal(JSON.stringify(env.DB.row), before);
  const logged = captured.map((line) => { try { return JSON.parse(line); } catch { return null; } }).find((item) => item?.event === "worldbook_story_save");
  assert.ok(logged.issues.some((issue) => issue.code === "ENTITY_BATCH_INCOMPATIBLE"));
  assert.doesNotMatch(JSON.stringify(logged), /紫龙|艾拉拉|秘密|world-mistport|v59-secret-id/);
  const state = { subject_id: "entry-elara", subject: "艾拉拉·雾港", field: "积分", to: "3", evidence };
  const repeated = { ...args, changes: [{ ...base, state_changes: [state] }, { ...base, state_changes: [state] }] };
  const blocked = (await call("prepare_story_update", repeated)).structuredContent;
  assert.equal(blocked.status, "needs_review");
  assert.ok(blocked.diagnostics.issues.some((issue) => issue.code === "ENTITY_BATCH_INCOMPATIBLE"));
  assert.equal(JSON.stringify(env.DB.row), before);
});

test("v59 cross-month backup preparation reports exact offending fields and corrected full batches pass", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const april = "2010年4月18日上海站结束。";
  const first = (await call("prepare_story_update", { world_id, raw_text: april, current_scene: april, session_title: "四月节点", changes: [] })).structuredContent;
  assert.equal((await call(first.next_call.tool, first.next_call.arguments)).structuredContent.status, "saved");
  const pack = (await call("prepare_turn", { world_id })).structuredContent;
  const scene = "2010年11月16日，合同尚未签署。", fact = "本季总计137分，领奖台3次。", raw_text = scene + "\n" + fact;
  const args = { ...pack.save_workflow.expected_arguments, mutation_id: "v59-cross-season-001", raw_text, current_scene: "十一月合同全部签好了。", session_title: "整季补档", changes: [
    { action: "new", type: "事件", title: "赛季成绩", evidence: fact, facts: ["本季拿到137积分。"], certainty: "confirmed", confidence: "high" },
  ] };
  const before = JSON.stringify(env.DB.row), rejected = await call("prepare_story_update", args);
  assert.equal(rejected.structuredContent.status, "needs_review");
  assert.ok(rejected.structuredContent.diagnostics.issues.some((issue) => issue.code === "SCENE_SOURCE_MISMATCH" && issue.path === "current_scene"));
  assert.ok(rejected.structuredContent.diagnostics.issues.some((issue) => issue.code === "FACT_SOURCE_MISMATCH" && issue.path === "changes[0].facts[0]"));
  assert.match(rejected.content[0].text, /FACT_SOURCE_MISMATCH/);
  assert.equal(JSON.stringify(env.DB.row), before);
  args.current_scene = scene; args.changes[0].facts = [fact];
  const lowConfidence = structuredClone(args); lowConfidence.changes[0].confidence = "low";
  const uncertain = (await call("prepare_story_update", lowConfidence)).structuredContent;
  assert.ok(uncertain.diagnostics.issues.some((issue) => issue.code === "CONFIDENCE_REVIEW_REQUIRED" && issue.path === "changes[0].confidence"));
  assert.equal(JSON.stringify(env.DB.row), before);
  const ready = (await call("prepare_story_update", args)).structuredContent;
  assert.equal(ready.status, "ready_to_save", JSON.stringify(ready)); assert.equal(ready.written, false);
  assert.equal(JSON.stringify(env.DB.row), before);
  const saved = (await call(ready.next_call.tool, ready.next_call.arguments)).structuredContent;
  assert.equal(saved.status, "saved"); assert.equal(saved.verified, true); assert.equal(saved.handoff.current_scene, scene);
});

test("v60 per-world cadence respects manual mode, batch boundaries and user override", async()=>{
 const worker=await loadWorker(),env=makeEnv(),world_id="world-mistport";
 const call=(name,args)=>mcpCall(worker,env,"tools/call",{name,arguments:args});
 let pack=(await call("prepare_turn",{world_id,include_player_preview:true})).structuredContent;
 assert.equal(pack.save_workflow.policy.mode,"smart");
 assert.doesNotMatch(pack.player_text,/pending_save_drafts|save_trigger|保存模式/);
 await call("set_world_save_policy",{world_id,mode:"manual",expected_version:0});
 pack=(await call("prepare_turn",{world_id})).structuredContent;
 assert.equal(pack.save_workflow.policy.mode,"manual");
 const raw_text="艾拉拉抵达庭院，探索结束。";
 let args={...pack.save_workflow.expected_arguments,mutation_id:"v60-cadence-test",raw_text,current_scene:raw_text,session_title:"场景结束",changes:[],save_trigger:"natural_boundary",boundary:{kind:"exploration_complete",outcome:raw_text}};
 const before=JSON.stringify(await readRowLibrary(env));
 assert.equal((await call("save_story_update",args)).structuredContent.status,"save_deferred");
 assert.equal(JSON.stringify(await readRowLibrary(env)),before);
 assert.equal(JSON.parse((await call("inspect_story_drafts",{world_id})).content[0].text).drafts.length,0);
 await call("set_world_save_policy",{world_id,mode:"smart",expected_version:1});
 pack=(await call("prepare_turn",{world_id})).structuredContent;
 args={...args,...pack.save_workflow.expected_arguments,save_trigger:"batch",pending_turns:2};
 assert.equal((await call("save_story_update",args)).structuredContent.status,"save_deferred");
 args.save_trigger="do_not_save"; args.pending_turns=5;
 assert.equal((await call("save_story_update",args)).structuredContent.status,"save_deferred");
 args.save_trigger="natural_boundary";args.boundary.outcome="原文没有的结果";
 assert.equal((await call("save_story_update",args)).structuredContent.status,"save_deferred");
 args.save_trigger="user_request";
 assert.equal((await call("save_story_update",args)).structuredContent.status,"saved");
 assert.equal((await call("save_story_update",args)).structuredContent.status,"already_saved");
});

test("v60 failed batch retains raw draft, patches by version and commits verified canon",async()=>{
 const worker=await loadWorker(),env=makeEnv(),world_id="world-mistport";
 const call=(name,args)=>mcpCall(worker,env,"tools/call",{name,arguments:args});
 const pack=(await call("prepare_turn",{world_id})).structuredContent;
 const raw_text="2014年11月16日，合同尚未签署。";
 const args={...pack.save_workflow.expected_arguments,mutation_id:"v60-draft-patch-001",raw_text,current_scene:"合同已经签署。",session_title:"谈判阶段",changes:[]};
 const rejected=(await call("save_story_update",args)).structuredContent;
 assert.equal(rejected.status,"needs_review");assert.equal(rejected.written,false);assert.equal(rejected.draft_saved,true);
 let resumed=(await call("prepare_turn",{world_id})).structuredContent;
 assert.equal(resumed.source_read_version,pack.source_read_version);
 assert.equal(resumed.pending_save_drafts.drafts.length,1);
 assert.doesNotMatch(JSON.stringify(resumed.pending_save_drafts),/合同|raw_text/);
 const inspected=await call("inspect_story_drafts",{world_id,draft_id:rejected.draft_id});
 const draft=JSON.parse(inspected.content[0].text);assert.equal(draft.payload.raw_text,raw_text);assert.equal(draft.authoritative,false);
 const illegal=await call("revise_story_draft",{draft_id:draft.id,expected_version:1,patches:[{path:"raw_text",value:"伪造原文"}]});assert.equal(illegal.isError,true);
 const patch=await call("revise_story_draft",{draft_id:draft.id,expected_version:1,patches:[{path:"current_scene",value:raw_text}]});
 const patched=JSON.parse(patch.content[0].text);assert.equal(patched.draft_version,2);assert.equal(patched.written,false);
 assert.equal((await call("revise_story_draft",{draft_id:draft.id,expected_version:1,patches:[{path:"session_title",value:"旧版本"}]})).isError,true);
 const saved=(await call("save_story_draft",{draft_id:draft.id,expected_version:2})).structuredContent;
 assert.equal(saved.status,"saved");assert.equal(saved.verified,true);
 const row=await readRowLibrary(env);assert.equal(saved.handoff.current_scene,raw_text);
 assert.equal(row.sessions.filter(s=>s.id===`session-${args.mutation_id}`).length,1);
 const replay=await call("save_story_draft",{draft_id:draft.id,expected_version:2});assert.equal(JSON.parse(replay.content[0].text).status,"commit_status_required");
 const committed=JSON.parse((await call("inspect_story_drafts",{world_id,draft_id:draft.id})).content[0].text);
 assert.equal(committed.status,"committed");assert.deepEqual(committed.payload,{});
});

test("v60 draft storage caps, version CAS and protected patch paths preserve source",async()=>{
 const bundled=await build({stdin:{contents:'export * from "./db/save-drafts";export * from "./lib/save-policy";',resolveDir:new URL("..",import.meta.url).pathname},bundle:true,platform:"node",format:"esm",write:false});
 const api=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
 const db=new MemoryD1(),payload={raw_text:"原始剧情",world_id:"w",mutation_id:"mutation-one",changes:[{facts:["摘录"]}]};
 const first=await api.stageDraft(db,"w","mutation-one",payload,[],"one");
 const duplicate=await api.stageDraft(db,"w","mutation-one",{...payload,raw_text:"改过"},[],"two");
 assert.equal(duplicate.draft_id,first.draft_id);assert.equal(duplicate.retained_original,true);
 assert.equal(JSON.parse((await api.readDraft(db,first.draft_id)).payload).raw_text,"原始剧情");
 const versions=await Promise.all([api.reviseDraft(db,first.draft_id,1,payload,"new1"),api.reviseDraft(db,first.draft_id,1,payload,"new2")]);
 assert.equal(versions.filter(Boolean).length,1);
 assert.equal(await api.claimDraft(db,first.draft_id,2),true);
 assert.equal(await api.reviseDraft(db,first.draft_id,2,payload,"bad"),false);
 await api.finishDraft(db,"mutation-one",false);
 for(let index=1;index<8;index++) assert.equal((await api.stageDraft(db,"w",`other-${index}`,payload,[],String(index))).draft_saved,true);
 assert.equal((await api.stageDraft(db,"w","overflow",payload,[],"last")).draft_error,"draft_capacity_reached");
 assert.equal((await api.stageDraft(db,"different-world","different",payload,[],"ok")).draft_saved,true);
 for(const path of ["raw_text","world_id","mutation_id","expected_checkpoint_id","changes[0].__proto__.polluted","changes[9].facts","changes[0].constructor.x"]) assert.throws(()=>api.patchSaveDraft(payload,[{path,value:"bad"}]));
 const patched=api.patchSaveDraft(payload,[{path:"changes[0].facts[0]",value:"正确摘录"}]);
 assert.equal(patched.changes[0].facts[0],"正确摘录");assert.equal(payload.changes[0].facts[0],"摘录");
});

test("v60 a lost draft completion receipt reuses original mutation without duplicate canon",async()=>{
 const worker=await loadWorker(),env=makeEnv(),world_id="world-mistport";
 const call=(name,args)=>mcpCall(worker,env,"tools/call",{name,arguments:args});
 const pack=(await call("prepare_turn",{world_id})).structuredContent, raw_text="艾拉拉抵达庭院。";
 const failed=(await call("save_story_update",{...pack.save_workflow.expected_arguments,mutation_id:"v60-lost-receipt",raw_text,current_scene:"抵达皇宫。",session_title:"抵达",changes:[]})).structuredContent;
 const patched=JSON.parse((await call("revise_story_draft",{draft_id:failed.draft_id,expected_version:1,patches:[{path:"current_scene",value:raw_text}]})).content[0].text);
 const prepare=env.DB.prepare.bind(env.DB);let dropped=false;
 env.DB.prepare=(query)=>{if(!dropped && /SET status = 'committed'/.test(query)){dropped=true;throw new Error("Simulated lost receipt after canon commit");}return prepare(query);};
 const firstReceipt=(await call("save_story_draft",{draft_id:failed.draft_id,expected_version:patched.draft_version})).structuredContent;
 assert.equal(firstReceipt.status,"saved");assert.equal(firstReceipt.verified,true);assert.equal(firstReceipt.cleanup_pending,true);
 const retry=JSON.parse((await call("save_story_draft",{draft_id:failed.draft_id,expected_version:patched.draft_version})).content[0].text);
 assert.equal(retry.status,"commit_status_required");
 assert.equal((await readRowLibrary(env)).sessions.filter(s=>s.id==="session-v60-lost-receipt").length,1);
});

test("v61 fresh native windows recover cloud save mode without old conversation or cursor",async()=>{
  const env=makeEnv(),firstWindow=await loadWorker();
  const call=async(worker,name,args)=>{
    const response=await localMcp(worker,env,"tools/call",{name,arguments:args});
    assert.equal(response.status,200); const envelope=await response.json();assert.equal(envelope.error,undefined);return envelope.result;
  };
  const original=(await call(firstWindow,"resume_world",{world_id:"world-mistport"})).structuredContent;
  const setting=(await call(firstWindow,"set_world_save_policy",{query:original.world.world_name,mode:"manual"})).structuredContent;
  assert.equal(setting.settings_saved,true); assert.equal(setting.changed,true); assert.equal(setting.mode,"manual"); assert.equal(setting.written,false);
  const persisted=await readRowLibrary(env), revision=env.DB.row.revision;
  assert.equal(persisted.sessions.length,1,"only the pre-existing demo story remains after changing mode");
  const nextWindow=await loadWorker();
  const resumed=await call(nextWindow,setting.next_call.tool,{...setting.next_call.arguments,include_player_preview:true});
  const pack=resumed.structuredContent;
  assert.equal(pack.session_bootstrap.source,"cloud_world_settings");assert.equal(pack.session_bootstrap.mode,"manual");
  assert.equal(pack.save_workflow.policy.mode,"manual");assert.equal(pack.head_checkpoint_id,original.head_checkpoint_id);
  assert.notEqual(pack.source_read_version,original.source_read_version);
  assert.match(pack.text.slice(0,650),/保存模式=manual/);assert.match(resumed.content[0].text,/保存模式=manual/);
  assert.doesNotMatch(pack.player_text,/本窗口执行规则|set_world_save_policy|保存模式=manual/);
  const fetched=JSON.parse((await call(nextWindow,"fetch",{id:`world:${pack.world_id}`})).content[0].text);
  assert.equal(fetched.metadata.save_policy.mode,"manual");assert.equal(fetched.metadata.resume_call.tool,"resume_world");
  assert.match(fetched.text.slice(0,650),/保存模式=manual/);
  const retried=(await call(nextWindow,"set_world_save_policy",{world_id:pack.world_id,mode:"manual",expected_version:0})).structuredContent;
  assert.equal(retried.status,"save_policy_unchanged");assert.equal(retried.settings_saved,true);assert.equal(retried.version,setting.version);
  assert.equal(env.DB.row.revision,revision,"retrying same setting does not write or increment revision");
  const conflict=(await call(firstWindow,"set_world_save_policy",{world_id:pack.world_id,mode:"smart",expected_version:0})).structuredContent;
  assert.equal(conflict.status,"save_policy_changed");assert.equal(conflict.settings_saved,false);assert.equal(conflict.mode,"manual");
  assert.equal(env.DB.row.revision,revision);
  const prepared=(await call(nextWindow,"prepare_turn",{world_id:pack.world_id,auto_read:false})).structuredContent;
  assert.equal(prepared.session_bootstrap.mode,"manual");assert.equal(prepared.save_workflow.change_mode.tool,"set_world_save_policy");
});

test("v61 discovery puts new-window routing first and mode switching only requires mode",async()=>{
  const worker=await loadWorker(),env=makeEnv();
  const initialized=await mcpCall(worker,env,"initialize",{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"fresh-window",version:"1"}});
  assert.match(initialized.instructions.slice(0,120),/新窗口.*resume_world/);
  assert.match(initialized.instructions.slice(0,400),/set_world_save_policy/);
  assert.ok(initialized.instructions.length<1700,"discovery instructions stay compact");
  const list=(await mcpCall(worker,env,"tools/list",{})).tools;
  const mode=list.find(tool=>tool.name==="set_world_save_policy");
  assert.deepEqual(mode.inputSchema.required,["mode"]);
  assert.match(mode.description,/我允许自动存档/);assert.match(mode.description,/只在我说时保存/);
  assert.equal(mode.annotations.readOnlyHint,false);
  const resume=list.find(tool=>tool.name==="resume_world");assert.match(resume.description,/新窗口/);assert.match(resume.description,/持久保存模式/);
  const guide=(await mcpCall(worker,env,"tools/call",{name:"get_usage_guide",arguments:{topic:"continue"}})).structuredContent;
  assert.match(guide.topic.steps[1],/session_bootstrap/);assert.doesNotMatch(JSON.stringify(guide),/v49|v50|v51/);
});

test("v61 ambiguous world names cannot change modes or use active browser world",async()=>{
  const bundled=await build({stdin:{contents:'export {cloneDefaultLibrary} from "./lib/worldbook";',resolveDir:new URL("..",import.meta.url).pathname},bundle:true,platform:"node",format:"esm",write:false});
  const {cloneDefaultLibrary}=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library=cloneDefaultLibrary(), world=library.worlds[0];
  const second=structuredClone(world);second.id="second-world";second.name="雾港另一条人生";second.savePolicy={mode:"manual",version:3,updatedAt:"2026-10-25"};
  library.worlds.push(second);library.activeWorldId=second.id;
  const env=makeEnv(),worker=await loadWorker();env.DB.row={owner_id:"site-owner",revision:1,updated_at:"2026-10-25",library_json:JSON.stringify(library)};
  const before=JSON.stringify(env.DB.row);
  const call=(args)=>mcpCall(worker,env,"tools/call",{name:"set_world_save_policy",arguments:args});
  for(const args of [{mode:"smart"},{query:"雾港",mode:"smart"},{query:"不存在的世界",mode:"smart"}]){
    const result=(await call(args)).structuredContent;
    assert.ok(["needs_choice","not_found"].includes(result.status));assert.equal(result.written,false);
    assert.equal(JSON.stringify(env.DB.row),before);
  }
  const result=(await call({world_id:world.id,mode:"manual"})).structuredContent;
  assert.equal(result.settings_saved,true);
  const row=await readRowLibrary(env);assert.equal(row.worlds.find(w=>w.id===second.id).savePolicy.version,3);
});


test("web and storage routes are served only over local loopback", async () => {
  const worker = await loadWorker(), env = makeEnv();
  for (const path of ["/", "/api/library", "/api/storage"]) {
    const publicResponse = await worker.fetch(new Request("https://worldbook.example" + path), env, ctx);
    assert.equal(publicResponse.status, 403);
  }
  const denied = await worker.fetch(new Request("http://localhost/api/library", {
    method: "PUT", body: "{}", headers: { origin: "http://localhost:8080" },
  }), env, ctx);
  assert.equal(denied.status, 403);
});

test("v63 Worldbook resources preserve old cards and reject unrelated namespaces",async()=>{
 const worker=await loadWorker(),env=makeEnv();
 const resources=(await mcpCall(worker,env,"resources/list",{})).resources;
 assert.ok(resources.every(item=>!item.uri.includes(LEGACY_NAMESPACE)));
 assert.ok(resources.some(item=>item.uri===`worldbook://guide/${APP_RELEASE}`));
 for(const namespace of ["worldbook",LEGACY_NAMESPACE])for(const kind of ["story-review","world-advance"]){
   const uri=`ui://${namespace}/${kind}-v62.html`;
   const result=await mcpCall(worker,env,"resources/read",{uri});
   assert.equal(result.contents[0].uri,uri);assert.match(result.contents[0].text,/Worldbook/);
 }
 for(const uri of ["ui://unrelated/story-review-v62.html","ui://worldbook/unknown-v62.html","ui://worldbook/story-review-v999.html"])await assert.rejects(()=>mcpCall(worker,env,"resources/read",{uri}));
});

async function saveV65Rule(call, mutation_id, raw_text, rules) {
  const pack = (await call("prepare_turn", { world_id: "world-mistport" })).structuredContent;
  return call("save_world_rules", { ...pack.save_workflow.expected_arguments, mutation_id, raw_text, rules });
}
const v65Rule = (title, text, extra = {}) => ({ action: "new", title, facts: [text], evidence: text, confidence: "high", ...extra });

test("v65 temporary overrides expire on a real scene change, survive forks, and restore on rewind", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  let saved = await saveV65Rule(call, "v65-persistent-001", "每站详细模拟。", [v65Rule("赛道记录甲", "每站详细模拟。", { rule_control: { duration: "persistent", slot: "pace" } })]);
  assert.equal(saved.structuredContent.status, "saved", JSON.stringify(saved));
  const baseId = saved.structuredContent.handoff.applied_entry_ids[0];
  saved = await saveV65Rule(call, "v65-temporary-001", "这一段快速模拟。", [v65Rule("指令乙", "这一段快速模拟。", { rule_control: { duration: "scene", slot: "pace", overrides: [baseId] } })]);
  assert.equal(saved.structuredContent.status, "saved", JSON.stringify(saved));
  const tempId = saved.structuredContent.handoff.applied_entry_ids[0];
  let pack = (await call("prepare_turn", { world_id })).structuredContent;
  const originalScene = pack.current_scene;
  assert.match(pack.rule_prompt.text, /这一段快速模拟/);
  assert.doesNotMatch(pack.rule_prompt.text, /每站详细模拟/);
  assert.equal(pack.rule_prompt.conflicts.length, 0);
  const fork = await call("create_branch", { world_id, name: "临时指令分支" });
  assert.equal(fork.isError, undefined, JSON.stringify(fork));
  pack = (await call("prepare_turn", { world_id })).structuredContent;
  assert.match(pack.rule_prompt.text, /这一段快速模拟/, "forking within a scene retains its scope epoch");
  const move = async (scene, mutation_id) => {
    const current = (await call("prepare_turn", { world_id })).structuredContent;
    const result = await call("save_story_update", { ...current.save_workflow.expected_arguments, mutation_id, save_trigger: "user_request", raw_text: `场景转至：${scene}`, session_title: "换场景", current_scene: scene, changes: [] });
    assert.equal(result.structuredContent.status, "saved", JSON.stringify(result));
  };
  await move("海岸", "v65-scene-move-001");
  pack = (await call("prepare_turn", { world_id })).structuredContent;
  assert.match(pack.rule_prompt.text, /每站详细模拟/);
  assert.doesNotMatch(pack.rule_prompt.text, /这一段快速模拟/);
  await move(originalScene, "v65-scene-return-001");
  pack = (await call("prepare_turn", { world_id })).structuredContent;
  assert.ok(!pack.rule_prompt.source_entry_ids.some((id) => id.endsWith(tempId)), "returning to the same scene label does not revive an expired directive");
  await call("rewind_branch", { world_id });
  await call("rewind_branch", { world_id });
  pack = (await call("prepare_turn", { world_id })).structuredContent;
  assert.match(pack.rule_prompt.text, /这一段快速模拟/);
  assert.doesNotMatch(pack.rule_prompt.text, /每站详细模拟/);
});

test("v65 rule replacement and retirement retain history, versions and original retry identity", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const first = await saveV65Rule(call, "v65-revision-old-001", "每个场景最多三段。", [v65Rule("行文协议丙", "每个场景最多三段。")]);
  const id = first.structuredContent.handoff.applied_entry_ids[0];
  const replaced = await saveV65Rule(call, "v65-revision-new-001", "改为每个场景最多两段。", [v65Rule("行文协议丙", "改为每个场景最多两段。", { action: "update", target_id: id, rule_control: { operation: "replace", duration: "persistent" } })]);
  assert.equal(replaced.structuredContent.status, "saved", JSON.stringify(replaced));
  let pack = (await call("prepare_turn", { world_id })).structuredContent;
  assert.match(pack.rule_prompt.text, /最多两段/);
  assert.doesNotMatch(pack.rule_prompt.text, /最多三段/);
  const library = await readRowLibrary(env), world = library.worlds.find((item) => item.id === world_id);
  assert.equal(world.entries.find((entry) => entry.id === id).ruleControl.version, 2);
  assert.ok(world.branches[0].checkpoints.some((point) => point.entries.some((entry) => entry.id === id && entry.content.includes("最多三段"))));
  const retired = await saveV65Rule(call, "v65-revision-end-001", "停用这条行文限制。", [v65Rule("行文协议丙", "停用这条行文限制。", { action: "update", target_id: id, rule_control: { operation: "retire" } })]);
  assert.equal(retired.structuredContent.status, "saved", JSON.stringify(retired));
  pack = (await call("prepare_turn", { world_id })).structuredContent;
  assert.ok(!pack.rule_prompt.source_entry_ids.some((ref) => ref.endsWith(id)));
  assert.ok(pack.rule_prompt.inactive_rule_count > 0);
  assert.equal((await readRowLibrary(env)).worlds[0].entries.find((entry) => entry.id === id).ruleControl.version, 3);
});

test("v65 compact continuation is evidence-backed, persists across windows and clears on scene changes", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  let pack = (await call("prepare_turn", { world_id })).structuredContent;
  const continuation = { phase: "合同谈判", awaiting: "老板正在等你回答。", pending_choice: "是否接受两年合同？", next_beat: "等候你的选择。", discussed_only: ["只是讨论买房，尚未购买。"] };
  const raw_text = Object.values(continuation).flat().join("\n");
  const args = { ...pack.save_workflow.expected_arguments, mutation_id: "v65-continuation-001", save_trigger: "user_request", raw_text, session_title: "谈判暂停", changes: [], continuation };
  const before = JSON.stringify(env.DB.row);
  const rejected = await call("save_story_update", { ...args, continuation: { awaiting: "原文没有的等待事项。" } });
  assert.equal(rejected.structuredContent.status, "needs_review");
  assert.equal(JSON.stringify(env.DB.row), before);
  const saved = await call("save_story_update", args);
  assert.equal(saved.structuredContent.status, "saved", JSON.stringify(saved));
  pack = (await call("resume_world", { world_id })).structuredContent;
  assert.deepEqual(pack.continuation, continuation);
  assert.equal(pack.state.some((state) => state.field.includes("购房")), false);
  assert.equal((await call("save_story_update", args)).structuredContent.status, "already_saved");
  const moved = await call("save_story_update", { ...pack.save_workflow.expected_arguments, mutation_id: "v65-continuation-move", save_trigger: "user_request", raw_text: "来到码头。", current_scene: "码头", session_title: "离开谈判", changes: [] });
  assert.equal(moved.structuredContent.status, "saved", JSON.stringify(moved));
  assert.equal((await call("resume_world", { world_id })).structuredContent.continuation, null);
  await call("rewind_branch", { world_id });
  assert.deepEqual((await call("resume_world", { world_id })).structuredContent.continuation, continuation);
});

test("v65 reply validation reports compact literal failures without claiming semantic compliance or echoing text", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const text = "赛后必须有reactions，禁止说替你决定，每次最多两段，并保留玩家选择权。";
  const saved = await saveV65Rule(call, "v65-reply-check-001", text, [v65Rule("回复规范丁", text, { rule_control: { checks: [
    { kind: "include", value: "reactions", when: "race_result" }, { kind: "exclude", value: "替你决定" },
    { kind: "max_paragraphs", value: "2" }, { kind: "semantic", value: "保留玩家选择权" },
  ] } })]);
  assert.equal(saved.structuredContent.status, "saved", JSON.stringify(saved));
  const pack = (await call("prepare_turn", { world_id })).structuredContent;
  assert.deepEqual(pack.rule_prompt.check_events, ["race_result"]);
  const before = JSON.stringify(await readRowLibrary(env));
  const check = (proposed_text, event = "race_result") => call("validate_turn", { ...pack.save_workflow.expected_arguments, proposed_text, event });
  const bad = await check("替你决定。\n\n第二段。\n\n第三段。");
  assert.equal(bad.structuredContent.status, "needs_revision");
  assert.deepEqual(bad.structuredContent.findings.map((item) => item.code), ["REQUIRED_TEXT_MISSING", "FORBIDDEN_TEXT", "PARAGRAPH_LIMIT"]);
  assert.equal(bad.structuredContent.proposed_text, undefined);
  assert.equal(bad.structuredContent.mandatory_rules, undefined);
  const good = await check("reactions：围场反馈。\n\n接下来由你选择。");
  assert.equal(good.structuredContent.findings.length, 0);
  assert.equal(good.structuredContent.status, "semantic_review_required");
  assert.ok(good.structuredContent.semantic_rule_ids.length > 0);
  assert.equal((await check("普通对白。", "general")).structuredContent.findings.length, 0);
  assert.equal(JSON.stringify(await readRowLibrary(env)), before);
});

test("v65 clock bounds, explicit conflicts and lossless deduplication stay read-only", async () => {
  const bundled = await build({ stdin: { contents: 'export {worldReadVersion} from "./lib/read-snapshot"; export {compileRulePrompt} from "./lib/rule-prompt"; export {activeRuleSet,ruleLifetime} from "./lib/rule-lifecycle"; export {cloneDefaultLibrary,ensureWorldBranches,activeCheckpoint} from "./lib/worldbook";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const { worldReadVersion, compileRulePrompt, activeRuleSet, ruleLifetime, cloneDefaultLibrary, ensureWorldBranches, activeCheckpoint } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library = cloneDefaultLibrary(), world = ensureWorldBranches(library.worlds[0], library.sessions), head = activeCheckpoint(world);
  const base = world.entries.find((entry) => entry.type === "规则");
  const control = { status: "active", version: 1, duration: "until_tick", until_tick: 2, until_unit: "scene", sourceSessionId: "source", anchorCheckpointId: head.id, anchorScene: head.currentScene };
  const bounded = { ...base, id: "clock-rule", ruleControl: control };
  assert.equal(ruleLifetime(bounded, world), "active");
  head.clock.tick = 2;
  assert.equal(ruleLifetime(bounded, world), "expired");
  head.clock.unit = "day";
  assert.equal(ruleLifetime(bounded, world), "unresolved", "unit changes cannot be guessed into a deadline");
  const first = { ...base, id: "slot-a", title: "规范甲", content: "慢速叙事。", ruleControl: { ...control, duration: "persistent", slot: "pace" } };
  const second = { ...first, id: "slot-b", title: "规范乙", content: "快速叙事。" };
  world.entries = [first, second];
  assert.equal(activeRuleSet(world).conflicts.length, 1);
  assert.equal(compileRulePrompt(world).status, "blocked");
  second.ruleControl = { ...second.ruleControl, overrides: [first.id] };
  assert.equal(activeRuleSet(world).conflicts.length, 0);
  assert.doesNotMatch(compileRulePrompt(world).text, /慢速叙事/);
  first.ruleControl = { ...first.ruleControl, overrides: [second.id] };
  assert.equal(compileRulePrompt(world).status, "blocked", "imported override cycles do not silently remove all rules");
  const fact = { id: "f1", text: "保留玩家自主选择权。", certainty: "confirmed", tier: "high", memoryKind: "fixed", knownBy: [], appliesTo: [], relatedEntityIds: [], sourceEvidence: "保留玩家自主选择权。", sourceSessionId: "s1", sourceName: "用户", createdAt: base.updatedAt };
  const duplicate = { ...base, id: "dedup-a", title: "去重甲", content: "完整存档正文", atomicFacts: [fact, { ...fact, id: "f2", sourceSessionId: "s2" }, { ...fact, id: "f3", certainty: "claim" }], factsUpdatedAt: base.updatedAt, factsContentLength: 6, legacyContentLength: 0, activeFactsStart: 0 };
  world.entries = [duplicate, { ...duplicate, id: "dedup-b", title: "去重乙" }];
  const before = JSON.stringify(world);
  const prompt = compileRulePrompt(world);
  assert.equal(prompt.merged_rule_count, 1);
  assert.equal(prompt.deduplicated_fact_count, 2);
  assert.equal(prompt.source_entry_ids.length, 2);
  assert.match(prompt.text, /claim/);
  assert.equal(prompt.text.split(fact.text).length - 1, 2, "certainty boundaries survive exact-text merging");
  assert.equal(JSON.stringify(world), before);
  library.worlds[0] = world;
  const readVersion = await worldReadVersion(library, world.id);
  head.sceneEpoch = "different-scene-epoch";
  assert.notEqual(await worldReadVersion(library, world.id), readVersion, "scene scope changes invalidate guarded reads even at the same HEAD");
});

async function autosaveV66Fixture() {
  const worker=await loadWorker(),env=makeEnv(),world_id="world-mistport";
  const bundled=await build({stdin:{contents:'export {cloneDefaultLibrary} from "./lib/worldbook";',resolveDir:new URL("..",import.meta.url).pathname},bundle:true,platform:"node",format:"esm",write:false});
  const {cloneDefaultLibrary}=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const initial=cloneDefaultLibrary();initial.worlds[0].protagonistId="entry-elara";
  env.DB.row={owner_id:"site-owner",revision:1,updated_at:"2026-10-29",library_json:JSON.stringify(initial)};
  const canonBefore=JSON.stringify(env.DB.row);
  const call=(name,args)=>mcpCall(worker,env,"tools/call",{name,arguments:args});
  const stage=async(raw_text,turn_id,extra={})=>{
    const pack=(await call("prepare_turn",{world_id})).structuredContent;
    const args={...pack.save_workflow.expected_arguments,raw_text,turn_id,...extra};
    return {args,result:await call("stage_story_turn",args)};
  };
  const extracted=(template,raws)=>({...template,session_title:"缓冲剧情合并",changes:raws.map((raw,index)=>({action:"new",type:"事件",title:`缓冲记录${index}-${raw.slice(0,5)}`,facts:[raw],evidence:raw,certainty:"confirmed",confidence:"high",memory_kind:"event"}))});
  return {worker,env,world_id,call,stage,extracted,canonBefore};
}

test("v66 unique staged turns survive a new window, flush as one verified commit and never enter HEAD early",async()=>{
  const f=await autosaveV66Fixture(),{env,call,world_id}=f;
  const raws=["东门出现青色灯笼。","西门挂起金色旗帜。","码头响起第三次钟声。"];
  const first=await f.stage(raws[0],"v66-turn-source-001");
  assert.equal(first.result.structuredContent.status,"buffered");
  assert.equal(first.result.structuredContent.canon_saved,false);
  assert.equal(first.result.structuredContent.should_flush,false);
  assert.equal(JSON.stringify(env.DB.row),f.canonBefore,"staging never changes the authoritative library");
  const duplicate=await call("stage_story_turn",first.args);
  assert.equal(duplicate.structuredContent.pending_turns,1);
  const fresh=await loadWorker(),response=await localMcp(fresh,env,"tools/call",{name:"resume_world",arguments:{world_id}});
  const resumed=(await response.json()).result.structuredContent;
  assert.equal(resumed.pending_autosave.pending_count,1);
  assert.equal(resumed.status,"needs_draft_read");
  assert.equal(resumed.automatic_read.ready_for_play,false);
  assert.equal(resumed.pending_autosave.buffers[0].next_call.arguments.reason,"window_handoff");
  assert.doesNotMatch(resumed.text,/东门出现青色灯笼/);
  await f.stage(raws[1],"v66-turn-source-002");
  const third=await f.stage(raws[2],"v66-turn-source-003",{boundary:{kind:"state_changed",outcome:raws[2],event_status:"ongoing"}});
  assert.equal(third.result.structuredContent.pending_turns,3);
  assert.equal(third.result.structuredContent.should_flush,true);
  const prepared=(await call("prepare_autosave",{world_id})).structuredContent;
  assert.equal(prepared.save_template.raw_text,raws.join("\n\n"));
  const args=f.extracted(prepared.save_template,raws);
  const saved=await call("save_story_update",args);
  assert.equal(saved.structuredContent.status,"saved",JSON.stringify(saved));
  assert.equal(saved.structuredContent.verified,true);
  const library=await readRowLibrary(env);
  assert.equal(library.sessions.filter((session)=>session.id===`session-${args.mutation_id}`).length,1);
  assert.equal(library.sessions.find((session)=>session.id===`session-${args.mutation_id}`).rawText,raws.join("\n\n"));
  assert.equal((await call("resume_world",{world_id})).structuredContent.pending_autosave.pending_count,0);
  assert.equal((await call("save_story_update",args)).structuredContent.status,"already_saved");
  assert.equal((await call("stage_story_turn",first.args)).structuredContent.status,"already_saved");
  assert.equal(env.DB.draftDb.prepare("SELECT COUNT(*) AS n FROM worldbook_autosave_turns WHERE raw_text != ''").get().n,0);
});

test("v66 manual mode, explicit skip, discussion and invalid boundaries never buffer source",async()=>{
  const f=await autosaveV66Fixture(),{env,call,world_id}=f;
  for(const [id,extra] of [["v66-skip-ooc",{record_kind:"discussion"}],["v66-skip-unchanged",{record_kind:"no_change"}],["v66-skip-user",{do_not_save:true}]]){
    const staged=await f.stage("这只是讨论，不推进剧情。",id,extra);
    assert.equal(staged.result.structuredContent.status,"buffer_skipped");
  }
  assert.equal((await f.stage("m","v66-skip-short-m")).result.structuredContent.status,"buffer_skipped");
  assert.equal((await f.stage("签约尚未完成。","v66-invalid-boundary",{boundary:{kind:"contract_signed",outcome:"双方签署正式合同。"}})).result.structuredContent.status,"boundary_source_mismatch");
  await call("set_world_save_policy",{world_id,mode:"manual"});
  assert.equal((await f.stage("钟声响起。","v66-manual-no-buffer")).result.structuredContent.reason,"manual_mode");
  assert.equal(env.DB.draftDb.prepare("SELECT COUNT(*) AS n FROM worldbook_autosave_buffers").get().n,0);
});

test("v66 buffer cadence uses server counts, exact complete source and version guards",async()=>{
  const f=await autosaveV66Fixture(),{call,world_id,env}=f;
  const one="围栏旁出现白色信封。",two="信封上有一枚红色印章。";
  const staged=await f.stage(one,"v66-server-count-001");
  const first=(await call("prepare_autosave",{world_id})).structuredContent;
  const args=f.extracted(first.save_template,[one]);
  const deferred=await call("save_story_update",{...args,save_trigger:"batch",pending_turns:99});
  assert.equal(deferred.structuredContent.status,"save_deferred","a caller cannot inflate a linked buffer's actual turn count");
  assert.equal(JSON.stringify(env.DB.row),f.canonBefore);
  const tampered=await call("save_story_update",{...args,raw_text:"删掉原文。"});
  assert.equal(tampered.structuredContent.status,"buffer_source_mismatch");
  await f.stage(two,"v66-server-count-002");
  assert.equal((await call("save_story_update",args)).structuredContent.status,"autosave_buffer_changed");
  const collision=await call("stage_story_turn",{...staged.args,raw_text:"用不同内容复用同一编号。"});
  assert.equal(collision.structuredContent.status,"turn_id_conflict");
  const handoff=(await call("prepare_autosave",{world_id,reason:"window_handoff"})).structuredContent;
  assert.equal(handoff.save_template.raw_text,`${one}\n\n${two}`);
  assert.equal(handoff.should_flush,false);
  assert.equal((await call("save_story_update",f.extracted(handoff.save_template,[one,two]))).structuredContent.status,"save_deferred");
  const saved=await call("save_story_update",{...f.extracted(handoff.save_template,[one,two]),save_trigger:"user_request"});
  assert.equal(saved.structuredContent.status,"saved",JSON.stringify(saved));
});

test("v66 a failed extraction keeps complete source and can repair under the same mutation",async()=>{
  const f=await autosaveV66Fixture(),{call,world_id,env}=f,raw="双方签署正式合同。";
  await f.stage(raw,"v66-repair-source-001",{boundary:{kind:"contract_signed",outcome:raw}});
  const prepared=(await call("prepare_autosave",{world_id})).structuredContent;
  assert.equal(prepared.should_flush,true);
  const bad=f.extracted(prepared.save_template,["捏造一份另一份合同。"]);
  const failed=await call("save_story_update",bad);
  assert.equal(failed.structuredContent.status,"needs_review");
  assert.equal(JSON.stringify(env.DB.row),f.canonBefore);
  const again=(await call("prepare_autosave",{world_id})).structuredContent;
  assert.equal(again.save_template.raw_text,raw);
  assert.equal(again.save_template.mutation_id,prepared.save_template.mutation_id);
  const saved=await call("save_story_update",f.extracted(again.save_template,[raw]));
  assert.equal(saved.structuredContent.status,"saved",JSON.stringify(saved));
  assert.equal((await call("resume_world",{world_id})).structuredContent.pending_autosave.pending_count,0);
});

test("v66 interrupted canon writes retain exact frozen parameters and reject new turns until recovery",async()=>{
  const f=await autosaveV66Fixture(),{call,world_id,env}=f,raw="探索完成，发现一枚铜币。";
  await f.stage(raw,"v66-interrupted-turn-001",{boundary:{kind:"exploration_complete",outcome:raw}});
  const prepared=(await call("prepare_autosave",{world_id})).structuredContent;
  const args=f.extracted(prepared.save_template,[raw]);
  env.DB.failBatchAt=1;
  assert.equal((await call("save_story_update",args)).isError,true);
  assert.equal(JSON.stringify(env.DB.row),f.canonBefore,"interrupted canon batch is atomic");
  const blocked=await f.stage("随后发现另一枚银币。","v66-during-unknown-002");
  assert.equal(blocked.result.structuredContent.source_saved,false);
  assert.equal(blocked.result.structuredContent.status,"commit_status_required");
  const recovery=(await call("prepare_autosave",{world_id})).structuredContent;
  assert.equal(recovery.status,"commit_status_required");
  assert.equal(recovery.retry_call.arguments.raw_text,raw);
  assert.equal(recovery.retry_call.arguments.mutation_id,args.mutation_id);
  assert.equal((await call("inspect_commit_status",{world_id,mutation_id:args.mutation_id})).structuredContent.status,"not_found");
  const different=await call("save_story_update",{...recovery.retry_call.arguments,session_title:"偷偷换一份提案"});
  assert.equal(different.structuredContent.status,"commit_status_required");
  const saved=await call(recovery.retry_call.tool,recovery.retry_call.arguments);
  assert.equal(saved.structuredContent.status,"saved",JSON.stringify(saved));
  const next=await f.stage("随后发现另一枚银币。","v66-during-unknown-002");
  assert.equal(next.result.structuredContent.status,"buffered");
  assert.notEqual(next.result.structuredContent.buffer_id,prepared.save_template.autosave.buffer_id);
});

test("v66 lost buffer cleanup receipts keep verified success and heal on the next stage",async()=>{
  const f=await autosaveV66Fixture(),{call,world_id,env}=f,raw="谈判结束，双方同意报价。";
  await f.stage(raw,"v66-cleanup-turn-001",{boundary:{kind:"negotiation_stage",outcome:raw}});
  const prepared=(await call("prepare_autosave",{world_id})).structuredContent;
  const original=env.DB.prepare.bind(env.DB);let dropped=false;
  env.DB.prepare=(query)=>{if(!dropped&&/worldbook_autosave_buffers SET status = \?/.test(query)){dropped=true;throw new Error("Simulated lost cleanup receipt");}return original(query);};
  const saved=await call("save_story_update",f.extracted(prepared.save_template,[raw]));
  assert.equal(saved.structuredContent.status,"saved",JSON.stringify(saved));
  assert.equal(saved.structuredContent.verified,true);
  assert.equal(saved.structuredContent.cleanup_pending,true);
  const resumed=(await call("resume_world",{world_id})).structuredContent;
  assert.equal(resumed.pending_autosave.pending_count,0,"proven canon is not reported as missing because cleanup failed");
  const proof=(await call("prepare_autosave",{world_id})).structuredContent;
  assert.equal(proof.status,"committed_current");assert.equal(proof.verified,true);
  const next=await f.stage("双方开始讨论下一阶段。","v66-cleanup-turn-002");
  assert.equal(next.result.structuredContent.status,"buffered");
  assert.notEqual(next.result.structuredContent.buffer_id,prepared.save_template.autosave.buffer_id);
});

test("v66 concurrent append is atomic and pending source never crosses branches",async()=>{
  const f=await autosaveV66Fixture(),{call,world_id,env}=f;
  const results=await Promise.all([f.stage("北岸升起白烟。","v66-parallel-turn-001"),f.stage("南岸升起青烟。","v66-parallel-turn-002")]);
  assert.ok(results.every((item)=>item.result.structuredContent.source_saved));
  const buffer=(await call("prepare_autosave",{world_id})).structuredContent;
  assert.equal(buffer.pending_turns,2);
  assert.equal(new Set(buffer.turn_ids).size,2);
  const revision=env.DB.row?.revision;
  const before=env.DB.draftDb.prepare("SELECT * FROM worldbook_autosave_buffers").all();
  await call("prepare_autosave",{world_id});
  assert.deepEqual(env.DB.draftDb.prepare("SELECT * FROM worldbook_autosave_buffers").all(),before);
  assert.equal(env.DB.row?.revision,revision,"preparation is read-only");
  await call("create_branch",{world_id,name:"缓冲隔离分支"});
  const mismatch=(await call("prepare_autosave",{world_id,buffer_id:buffer.buffer_id})).structuredContent;
  assert.equal(mismatch.status,"branch_mismatch");
  assert.equal(mismatch.save_template,undefined);
});

test("v66 interrupted staging rolls back both counter and turn and retries without losing source",async()=>{
  const f=await autosaveV66Fixture(),{env,call}=f;
  env.DB.failBatchAt=1;
  const failed=await f.stage("南门发现一张通行证。","v66-stage-rollback-001");
  assert.equal(failed.result.isError,true);
  assert.equal(env.DB.draftDb.prepare("SELECT COUNT(*) AS n FROM worldbook_autosave_turns").get().n,0);
  assert.equal(env.DB.draftDb.prepare("SELECT turn_count FROM worldbook_autosave_buffers").get().turn_count,0);
  const retry=await call("stage_story_turn",failed.args);
  assert.equal(retry.structuredContent.status,"buffered");
  assert.equal(retry.structuredContent.pending_turns,1);
  assert.equal(JSON.stringify(env.DB.row),f.canonBefore);
});

test("v66 no-change batches retain non-canonical raw source and mode changes do not erase proven receipts",async()=>{
  const f=await autosaveV66Fixture(),{call,env,world_id}=f,raw="重复已有设定，没有新增事实。";
  await f.stage(raw,"v66-no-change-turn-001");
  const prepared=(await call("prepare_autosave",{world_id,reason:"window_handoff"})).structuredContent;
  const noChange=await call("save_story_update",{...prepared.save_template,session_title:"无新事实",save_trigger:"user_request",changes:[]});
  assert.equal(noChange.structuredContent.status,"no_changes");
  assert.equal(JSON.stringify(env.DB.row),f.canonBefore);
  assert.equal((await call("resume_world",{world_id})).structuredContent.pending_autosave.pending_count,0);
  const archive=(await call("prepare_autosave",{world_id,buffer_id:prepared.buffer_id})).structuredContent;
  assert.equal(archive.status,"no_changes");assert.equal(archive.raw_text,raw);
  const nextRaw="灯塔的守门人递来一封信。";
  await f.stage(nextRaw,"v66-mode-receipt-002",{boundary:{kind:"state_changed",outcome:nextRaw,event_status:"ongoing"}});
  const next=(await call("prepare_autosave",{world_id,reason:"window_handoff"})).structuredContent;
  const args=f.extracted(next.save_template,[nextRaw]);
  assert.equal((await call("save_story_update",args)).structuredContent.status,"saved");
  await call("set_world_save_policy",{world_id,mode:"manual"});
  const proof=await call("save_story_update",args);
  assert.equal(proof.structuredContent.status,"already_saved");assert.equal(proof.structuredContent.verified,true);
});

test("v66 deleting a world atomically removes its pending autosave source",async()=>{
  const f=await autosaveV66Fixture(),{call,world_id,env,worker}=f;
  await f.stage("北侧的旧门已经打开。","v66-delete-buffer-001");
  await call("create_world",{name:"保留的独立世界"});
  assert.equal(env.DB.draftDb.prepare("SELECT COUNT(*) AS n FROM worldbook_autosave_turns").get().n,1);
  const bundled=await build({stdin:{contents:'export {deleteWorldFromLibrary} from "./lib/worldbook"; export {putStoredLibrary} from "./db/worldbook-store";',resolveDir:new URL("..",import.meta.url).pathname},bundle:true,platform:"node",format:"esm",write:false});
  const {deleteWorldFromLibrary,putStoredLibrary}=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const saved=await putStoredLibrary(env.DB,deleteWorldFromLibrary(await readRowLibrary(env),world_id),env.DB.row.revision);
  assert.ok(saved);

  assert.equal(env.DB.draftDb.prepare("SELECT COUNT(*) AS n FROM worldbook_autosave_buffers").get().n,0);
  assert.equal(env.DB.draftDb.prepare("SELECT COUNT(*) AS n FROM worldbook_autosave_turns").get().n,0);
  assert.equal((await readRowLibrary(env)).worlds.some((world)=>world.id===world_id),false);
});

test("v66 explicitly excluded batches are cleared and cannot auto-reappear in a new window",async()=>{
  const f=await autosaveV66Fixture(),{call,world_id,env}=f,raw="这段剧情只临时游玩，不保留。";
  const staged=await f.stage(raw,"v66-excluded-turn-001");
  const prepared=(await call("prepare_autosave",{world_id,reason:"window_handoff"})).structuredContent;
  const canceled=await call("save_story_update",{...prepared.save_template,session_title:"取消本批保存",save_trigger:"do_not_save",changes:[]});
  assert.equal(canceled.structuredContent.status,"buffer_excluded");
  assert.equal(canceled.structuredContent.source_cleared,true);
  assert.equal(JSON.stringify(env.DB.row),f.canonBefore);
  assert.equal(env.DB.draftDb.prepare("SELECT raw_text FROM worldbook_autosave_turns").get().raw_text,"");
  assert.equal((await call("resume_world",{world_id})).structuredContent.pending_autosave.pending_count,0);
  const replay=await call("stage_story_turn",staged.args);
  assert.equal(replay.structuredContent.status,"buffer_excluded");
  assert.equal(replay.structuredContent.source_saved,false);
  assert.equal((await call("save_story_update",f.extracted(prepared.save_template,[raw]))).structuredContent.status,"buffer_closed");
});


test("v67 three narrative turns preserve an unanswered invitation across fresh clients and replay", async () => {
  const f = await autosaveV66Fixture(), { call, world_id, env } = f;
  const raws = ["玩家：m。GM：信使送来冬夜宴会的邀请。", "玩家：看看。GM：邀请注明周五晚八点。", "玩家：m。GM：是否接受邀请，仍待玩家选择。"];
  for (let i = 0; i < raws.length; i++) {
    const staged = await f.stage(raws[i], `v67-invitation-turn-${i}`, i === 2 ? {event_id:"winter-invitation",boundary:{kind:"state_changed",outcome:raws[i],event_status:"ongoing"}} : {event_id:"winter-invitation"});
    assert.equal(staged.result.structuredContent.source_saved, true);
    assert.equal(staged.result.structuredContent.should_flush, i === 2);
  }
  const prepared = (await call("prepare_autosave", { world_id })).structuredContent;
  assert.deepEqual(prepared.extraction_contract.required, ["session_title", "changes"]);
  const continuation = { pending_choice: "是否接受邀请，仍待玩家选择。" };
  const args = { ...f.extracted(prepared.save_template, raws), continuation };
  const saved = (await call("save_story_update", args)).structuredContent;
  assert.equal(saved.verified, true);
  assert.deepEqual(saved.next_call, { tool: "resume_world", arguments: { world_id } });
  const fresh = await loadWorker();
  const response = await localMcp(fresh, env, "tools/call", { name: saved.next_call.tool, arguments: saved.next_call.arguments });
  const resumed = (await response.json()).result.structuredContent;
  assert.deepEqual(resumed.continuation, continuation);
  assert.equal(resumed.pending_autosave.pending_count, 0);
  assert.equal((await call("save_story_update", args)).structuredContent.status, "already_saved");
  const library = await readRowLibrary(env);
  assert.equal(library.sessions.filter(s => s.id === `session-${args.mutation_id}`).length, 1);
});

test("v67 an interrupted handoff below cadence blocks same-window play until recovered", async () => {
  const f = await autosaveV66Fixture(), { call, world_id, env } = f;
  const raw = "桌上留下一封尚未打开的信。";
  await f.stage(raw, "v67-short-interrupted-turn",{boundary:{kind:"state_changed",outcome:raw,event_status:"ongoing"}});
  const prepared = (await call("prepare_autosave", { world_id, reason: "window_handoff" })).structuredContent;
  const args = f.extracted(prepared.save_template, [raw]);
  env.DB.failBatchAt = 1;
  assert.equal((await call("save_story_update", args)).isError, true);
  env.DB.draftDb.prepare("UPDATE worldbook_autosave_buffers SET has_boundary = 0").run();
  const pack = (await call("prepare_turn", { world_id })).structuredContent;
  assert.equal(pack.status, "needs_autosave");
  assert.equal(pack.automatic_read.ready_for_play, false);
  const next = pack.read_workflow.next_calls[0];
  const recovery = (await call(next.tool, next.arguments)).structuredContent;
  assert.equal(recovery.status, "commit_status_required");
  assert.deepEqual(recovery.retry_call.arguments, JSON.parse(env.DB.draftDb.prepare("SELECT submission_payload FROM worldbook_autosave_buffers WHERE id = ?").get(prepared.buffer_id).submission_payload));
  assert.equal((await call(recovery.retry_call.tool, recovery.retry_call.arguments)).structuredContent.verified, true);
});

test("v67 health distinguishes ambiguous names, dangling IDs and partial candidates without mutation", async () => {
  const bundled = await build({ stdin: { contents: 'export {checkWorldHealth} from "./lib/memory-integrity"; export {cloneDefaultLibrary} from "./lib/worldbook";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const { checkWorldHealth, cloneDefaultLibrary } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const world = cloneDefaultLibrary().worlds[0], base = world.entries[0];
  world.entries = [{ ...base, id: "a", title: "同名", aliases: [] }, { ...base, id: "b", title: "同名", aliases: [] }, { ...base, id: "c", title: "车队技术记录", aliases: [] }];
  world.stateEvents = [
    { id: "s1", subject: "同名", field: "排名", to: "1", evidence: "同名排名1" },
    { id: "s2", subject: "车队", field: "排名", to: "2", evidence: "车队排名2" },
    { id: "s3", subjectId: "missing", subject: "同名", field: "积分", to: "3", evidence: "同名积分3" }
  ];
  const before = JSON.stringify(world), issues = checkWorldHealth(world).issues;
  assert.equal(issues.find(x => x.state?.id === "s1").code, "ambiguous_state");
  const orphan = issues.find(x => x.state?.id === "s2");
  assert.equal(orphan.state.evidence, "车队排名2");
  assert.equal(orphan.candidates[0].match, "partial_name");
  assert.equal(issues.find(x => x.state?.id === "s3").code, "orphan_state");
  assert.equal(JSON.stringify(world), before);
});


async function memoryV68Fixture() {
  const bundled = await build({ stdin: { contents: 'export {prepareAutomaticContext} from "./lib/automatic-context"; export {compileRuntimeContext} from "./lib/runtime-compiler"; export {cloneDefaultLibrary,ensureWorldBranches,activeCheckpoint,updateWorkingCheckpoint} from "./lib/worldbook";', resolveDir: new URL("..", import.meta.url).pathname }, bundle: true, platform: "node", format: "esm", write: false });
  const api = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const library = api.cloneDefaultLibrary(), world = library.worlds[0];
  world.protagonistId = "entry-elara";
  const card = (id, title, facts, extra = {}) => {
    const at = "2026-10-30T00:00:00Z", content = facts.map(f => f.text).join("\n");
    return { ...world.entries.find(e => e.id === "entry-elara"), id, title, aliases: [], triggers: [title], tags: [], type: "角色", mode: "keyword", priority: 50, pinned: false, tier: "medium", certainty: "confirmed", memoryKind: "fixed", visibility: "public", appliesTo: [], secretFacts: [],
      atomicFacts: facts.map((f, i) => ({ id: `${id}-f${i}`, certainty: "confirmed", tier: "medium", memoryKind: "fixed", appliesTo: [], knownBy: [], relatedEntityIds: [], sourceSessionId: "source-original", sourceEvidence: f.text, createdAt: at, ...f })),
      content, factsUpdatedAt: at, factsContentLength: content.length, legacyContentLength: 0, activeFactsStart: 0, createdAt: at, updatedAt: at, ...extra };
  };
  return { ...api, library, world, card };
}

test("v68 medium facts cannot vanish behind a ready flag and scoped supplements avoid whole-card history", async () => {
  const f = await memoryV68Fixture(), { library, world, card } = f;
  const facts = Array.from({ length: 8 }, (_, i) => ({ text: `约束${i}：${"需要遵守已确认的约定。".repeat(30)}` }));
  facts.push({ text: "无关远方档案".repeat(800), appliesTo: ["远方未到访的大陆"] });
  world.entries.push(card("v68-guest", "来访剑客", facts));
  const before = JSON.stringify(library);
  const raw = f.compileRuntimeContext(library, world.id, "询问来访剑客", 6000);
  const ref = `entry:${world.id}:v68-guest`;
  assert.ok(raw.context_manifest.read_before_play.some(x => x.arguments.id === ref));
  const pack = f.prepareAutomaticContext(library, world.id, "询问来访剑客", 6000, "https://example.test", "v68-read");
  assert.ok(pack.automatic_read.projected_ids.includes(ref));
  assert.ok(!pack.automatic_read.completed_ids.includes(ref), "projection is not advertised as full history");
  assert.match(pack.text, /约束7/);
  assert.doesNotMatch(pack.text, /无关远方档案/);
  assert.ok(pack.automatic_read.added_chars < world.entries.at(-1).content.length);
  assert.equal(JSON.stringify(library), before);
});

test("v68 pending choices retrieve low-tier characters without treating plans or discussion as presence", async () => {
  const f = await memoryV68Fixture(), { library, world, card } = f;
  world.entries.push(card("v68-celia", "Mira", [{ text: "Mira只提出邀请，尚未得到答复。" }], { tier: "low" }));
  world.entries.push(card("v68-discussion", "讨论人物", [{ text: "讨论人物不应自动进入本轮。" }], { tier: "low" }));
  let ready = f.ensureWorldBranches(world, library.sessions);
  const continuation = { pending_choice: "是否接受Mira的邀请？", next_beat: "计划见到讨论人物", discussed_only: ["讨论人物的设计"] };
  f.activeCheckpoint(ready).continuation = continuation;
  library.worlds[0] = ready;
  const pack = f.prepareAutomaticContext(library, world.id, "m", 6000, "https://example.test", "v68-read");
  assert.match(pack.text, /Mira只提出邀请/);
  assert.doesNotMatch(pack.text, /讨论人物不应自动进入/);
  assert.deepEqual(pack.continuation, continuation);
  assert.ok(!pack.authoritative_head.active_entity_ids.includes("v68-celia"), "retrieval is not evidence of presence");
});

test("v68 direct dependencies beyond the candidate cap stay in the required read queue", async () => {
  const f = await memoryV68Fixture(), { library, world, card } = f;
  const names = Array.from({ length: 15 }, (_, i) => `事件编号${i}号`);
  for (const [i, name] of names.entries()) world.entries.push(card(`v68-event-${i}`, name, [{ text: `${name}有一项仍需核对的约定。` }], { type: "事件", memoryKind: "event" }));
  const pack = f.compileRuntimeContext(library, world.id, names.join("、"), 6000, "v68-read");
  const dependencies = new Set([...pack.context_manifest.selection.filter(x => x.status !== "omitted").map(x => x.id), ...pack.context_manifest.read_before_play.map(x => x.arguments.id)]);
  for (let i = 0; i < names.length; i++) assert.ok(dependencies.has(`entry:${world.id}:v68-event-${i}`));
});

test("v68 oversized applicable facts remain pending instead of claiming a complete read", async () => {
  const f = await memoryV68Fixture(), { library, world, card } = f;
  world.entries.push(card("v68-long", "长篇证人", Array.from({ length: 60 }, (_, i) => ({ text: `证据${i}：${"证人陈述尚需结合原文核实。".repeat(40)}`, certainty: "claim" }))));
  const pack = f.prepareAutomaticContext(library, world.id, "询问长篇证人", 6000, "https://example.test", "v68-read");
  assert.equal(pack.automatic_read.ready_for_play, false);
  assert.equal(pack.read_workflow.status, "needs_context");
  assert.ok(pack.context_manifest.read_before_play.some(x => x.arguments.id === `entry:${world.id}:v68-long`));
});

test("v70 event autosave ignores turn count and length, preserves drafts across windows and saves one evidenced result", async () => {
  const f = await autosaveV66Fixture(), { call, env, world_id } = f;
  const raws = [];
  for (let i = 0; i < 22; i++) {
    const raw = `谈判第${i}段：${"双方仍在讨论交付条件。".repeat(60)}`;
    raws.push(raw);
    const staged = (await f.stage(raw, `v70-long-draft-${i}`, { event_id: "harbor-negotiation" })).result.structuredContent;
    assert.equal(staged.status, "buffered");
    assert.equal(staged.should_flush, false);
    assert.equal(staged.next_call, null);
  }
  assert.equal(JSON.stringify(env.DB.row), f.canonBefore);
  const resumed = (await call("resume_world", { world_id })).structuredContent;
  assert.equal(resumed.status, "needs_draft_read");
  assert.equal(resumed.pending_autosave.buffers[0].should_flush, false);
  const draft = (await call("prepare_autosave", { world_id, reason: "window_handoff" })).structuredContent;
  assert.equal(draft.status, "draft_restored");
  assert.equal(draft.should_flush, false);
  assert.equal(draft.save_template.raw_text, raws.join("\n\n"));
  assert.equal(draft.events.length, 1, "repeated ongoing event markers are compacted without dropping raw source");
  assert.ok(draft.events.every(e => e.event_id === "harbor-negotiation" && e.status === "ongoing"));
  const refused = await call("save_story_update", { ...draft.save_template, session_title: "不应按轮数存档", changes: [], save_trigger: "batch", pending_turns: 99 });
  assert.equal(refused.structuredContent.status, "save_deferred");
  const raw = "双方终于签署了港口交付合同。";
  const staged = (await f.stage(raw, "v70-negotiation-result", { event_id: "harbor-negotiation", boundary: { kind: "contract_signed", outcome: raw } })).result.structuredContent;
  assert.equal(staged.should_flush, true);
  const ready = (await call(staged.next_call.tool, staged.next_call.arguments)).structuredContent;
  assert.equal(ready.save_template.raw_text, [...raws, raw].join("\n\n"));
  const saved = (await call("save_story_update", f.extracted(ready.save_template, [raw]))).structuredContent;
  assert.equal(saved.verified, true, JSON.stringify(saved));
  const library = await readRowLibrary(env);
  assert.equal(library.sessions[0].storyEvents.at(-1).status, "resolved");
  assert.equal((await call("prepare_turn", { world_id })).structuredContent.active_story_events, undefined);
});

test("v70 a single milestone saves immediately while an unanswered event stays ongoing across saves", async () => {
  const f = await autosaveV66Fixture(), { call, world_id } = f;
  const raw = "信使递来了邀请，是否接受仍待玩家选择。";
  const staged = (await f.stage(raw, "v70-invitation-arrived", { event_id: "invitation-evening", boundary: { kind: "state_changed", outcome: raw, event_status: "ongoing" } })).result.structuredContent;
  assert.equal(staged.pending_turns, 1);
  assert.equal(staged.should_flush, true);
  const ready = (await call("prepare_autosave", { world_id })).structuredContent;
  const saved = (await call("save_story_update", { ...f.extracted(ready.save_template, [raw]), continuation: { pending_choice: "是否接受仍待玩家选择。" } })).structuredContent;
  assert.equal(saved.verified, true);
  const resumed = (await call("resume_world", { world_id, include_player_preview: true })).structuredContent;
  assert.equal(resumed.active_story_events.events[0].event_id, "invitation-evening");
  assert.equal(resumed.continuation.pending_choice, "是否接受仍待玩家选择。");
  assert.doesNotMatch(resumed.player_text, /invitation-evening|active_story_events/);
  const resolved = "玩家婉拒了这次邀请，信使转身离开。";
  await f.stage(resolved, "v70-invitation-declined", { event_id: "invitation-evening", boundary: { kind: "major_choice", outcome: resolved } });
  const next = (await call("prepare_autosave", { world_id })).structuredContent;
  assert.equal((await call("save_story_update", { ...f.extracted(next.save_template, [resolved]), continuation: {} })).structuredContent.verified, true);
  assert.equal((await call("resume_world", { world_id })).structuredContent.active_story_events, undefined);
  await call("rewind_branch", { world_id });
  assert.equal((await call("prepare_turn", { world_id })).structuredContent.active_story_events.events[0].event_id, "invitation-evening");
});

test("v70 saved events cue only related plans and source-linked NPC settlement is branch-safe and idempotent", async () => {
  const f = await autosaveV66Fixture(), { call, world_id } = f;
  const agenda = (await call("create_world_agenda", { world_id, actor: "灰潮商会", actor_id: "entry-greytide", objective: "秘密核对来信", resources: ["港口信使"], obstacles: ["未核实信件真伪"] })).structuredContent;
  const other = (await call("create_world_agenda", { world_id, actor: "北岸工匠", objective: "修补渔网" })).structuredContent;
  assert.equal((await call("prepare_turn", { world_id })).structuredContent.offscreen_followup, undefined);
  const raw = "灰潮商会收到一封密封的信件。";
  await f.stage(raw, "v70-letter-delivered", { event_id: "letter-delivery", boundary: { kind: "state_changed", outcome: raw, event_status: "ongoing" } });
  assert.equal((await call("prepare_turn", { world_id })).structuredContent.offscreen_followup, undefined, "uncommitted drafts must not drive NPCs");
  const ready = (await call("prepare_autosave", { world_id })).structuredContent;
  assert.equal((await call("save_story_update", f.extracted(ready.save_template, [raw]))).structuredContent.verified, true);
  const pack = (await call("resume_world", { world_id, include_player_preview: true })).structuredContent;
  const cue = pack.offscreen_followup;
  assert.equal(cue.pending_count, 1);
  assert.equal(cue.candidates[0].agenda_id, agenda.agenda_id);
  assert.doesNotMatch(pack.player_text, /秘密核对来信|source_session_id|offscreen_followup/);
  const details = (await call(cue.next_call.tool, cue.next_call.arguments)).structuredContent;
  assert.deepEqual(details.agendas.map(a => a.id), [agenda.agenda_id]);
  const args = { world_id, source_session_id: cue.candidates[0].source_session_id, ticks: 0, unit: "scene", label: "信件送达后", outcomes: [{ agenda_id: agenda.agenda_id, outcome: "stalled", progress_delta: 0, description: "商会等待信使核对来信来源。", causes: ["未核实信件真伪"], visibility: "gm_only", known_by: [] }] };
  assert.equal((await call("prepare_world_advance", { ...args, ticks: 1 })).isError, true);
  assert.equal((await call("prepare_world_advance", { ...args, source_session_id: "session-missing" })).isError, true);
  assert.equal((await call("prepare_world_advance", { ...args, outcomes: [{ ...args.outcomes[0], agenda_id: other.agenda_id }] })).isError, true);
  const card = (await call("prepare_world_advance", args)).structuredContent;
  assert.equal((await call("prepare_turn", { world_id })).structuredContent.offscreen_followup.pending_count, 1, "read-only review does not settle anything");
  const committed = (await call("commit_world_advance", card.commit_payload)).structuredContent;
  assert.equal(committed.verified, true);
  assert.equal(committed.clock.tick, details.clock.tick);
  assert.equal(committed.clock.label, details.clock.label);
  assert.equal((await call("commit_world_advance", card.commit_payload)).structuredContent.already_committed, true);
  assert.equal((await call("prepare_world_advance", { ...args, advance_id: "v70-duplicate-source" })).isError, true);
  assert.equal((await call("prepare_turn", { world_id })).structuredContent.offscreen_followup, undefined);
  await call("rewind_branch", { world_id });
  assert.equal((await call("prepare_turn", { world_id })).structuredContent.offscreen_followup.pending_count, 1, "rewind restores pending work with checkpoint");
  await call("rewind_branch", { world_id });
  assert.equal((await call("prepare_world_advance", args)).isError, true, "a source outside the active branch cannot trigger work");
});

test("v70 explicit elapsed story time cues distant plans but never retroactively enrolls newly created goals", async () => {
  const f = await autosaveV66Fixture(), { call, world_id } = f;
  const agenda = (await call("create_world_agenda", { world_id, actor: "远方工匠", objective: "修复钟楼" })).structuredContent;
  const raw = "玩家在旅馆休息，三天过去了。";
  await f.stage(raw, "v70-time-elapsed-source", { boundary: { kind: "time_elapsed", outcome: raw } });
  const ready = (await call("prepare_autosave", { world_id })).structuredContent;
  assert.equal((await call("save_story_update", f.extracted(ready.save_template, [raw]))).structuredContent.verified, true);
  const cue = (await call("prepare_turn", { world_id })).structuredContent.offscreen_followup;
  assert.equal(cue.pending_count, 1);
  assert.equal(cue.candidates[0].agenda_id, agenda.agenda_id);
  assert.equal(cue.candidates[0].reason, "世界内时间经过");
  await call("create_world_agenda", { world_id, actor: "新来的使者", objective: "准备赴任" });
  assert.equal((await call("prepare_turn", { world_id })).structuredContent.offscreen_followup.pending_count, 1);
  assert.equal((await call(cue.next_call.tool, cue.next_call.arguments)).structuredContent.status, "snapshot_changed", "a followup cannot silently mix agenda snapshots");
});


test("v71 streaming storage preserves JSON and surrogate boundaries", async () => {
  const { encodeStoredValue, storedJsonFingerprint } = await import("../lib/storage-codec.ts");
  const value = { prefix: "中".repeat(32755) + "🐉", escaped: '\n\t"\\', missing: undefined, items: [undefined, NaN, Infinity, -0, "\ud800", "尾"], long: "剧情🐉".repeat(22000) };
  const json = JSON.stringify(value), encoded = await encodeStoredValue(value);
  assert.equal(await decodeStoredJson(encoded.payload), json);
  assert.equal(encoded.fingerprint, await storedJsonFingerprint(json));
  assert.notEqual(encoded.fingerprint, (await encodeStoredValue({ ...value, escaped: "changed" })).fingerprint);
  const cycle = {}; cycle.self = cycle;
  await assert.rejects(encodeStoredValue(cycle), /循环引用/);
});

test("v71 reuses a checked baseline, detects in-place edits, and verifies persisted bytes", async () => {
  const bundled = await build({ entryPoints: [new URL("../db/worldbook-store.ts", import.meta.url).pathname], bundle: true, platform: "node", format: "esm", write: false });
  const api = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
  const { sqliteD1 } = await import("./helpers/sqlite-d1.mjs"), db = await sqliteD1();
  const library = { version: 1, activeWorldId: "world-one", worlds: [{id:"world-one",name:"旧世界",genre:"",premise:"",entries:[]}], sessions: [] };
  await api.putStoredLibrary(db, library, 0);
  db.reads = 0;
  const baseline = await api.getStoredLibrary(db);
  baseline.library.worlds[0].name = "原地修改也要保存";
  const stored = await api.putStoredLibrary(db, baseline.library, baseline.revision, undefined, undefined, baseline);
  assert.equal(db.reads, 2, "one initial read and one compressed readback; no repeated full-library load");
  assert.equal((await api.getStoredLibrary(db)).library.worlds[0].name, "原地修改也要保存");
  assert.equal(await api.putStoredLibrary(db, library, baseline.revision, undefined, undefined, baseline), null, "stale baseline cannot overwrite a new revision");
  const batch = db.batch.bind(db); let corrupt = true;
  db.batch = async statements => {
    const result = await batch(statements);
    if (corrupt && /^(UPDATE|INSERT).*worldbook_heads/i.test(statements[0].query)) {
      corrupt = false;
      db.sql.prepare("UPDATE worldbook_parts SET payload = 'corrupted' WHERE item_id = 'world-one'").run();
    }
    return result;
  };
  await assert.rejects(api.putStoredLibrary(db, { ...stored.library, worlds: [{...stored.library.worlds[0], name:"读回必须核实"}] }, stored.revision, undefined, undefined, stored), error => error.code === "STORAGE_READBACK_MISMATCH");
  db.sql.close();
});

test("v71 interrupted submitting v2 draft retains source and retries original mutation exactly once", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const pack = (await call("prepare_turn", {world_id})).structuredContent, raw_text = "艾拉拉抵达庭院。", mutation_id = "v71-interrupted-draft";
  const rejected = (await call("save_story_update", {...pack.save_workflow.expected_arguments, mutation_id, raw_text, current_scene:"未发生的剧情。", session_title:"抵达", changes:[]})).structuredContent;
  assert.equal(rejected.status, "needs_review");
  const draft_id = rejected.draft_id;
  await call("revise_story_draft", {draft_id,expected_version:1,patches:[{path:"current_scene",value:raw_text}]});
  env.DB.failBatchAt = 1;
  const failed = (await call("save_story_draft", {draft_id,expected_version:2})).structuredContent;
  assert.equal(failed.code, "DRAFT_SUBMISSION_INTERRUPTED"); assert.equal(failed.written, null);
  assert.equal(failed.next_call.tool, "inspect_commit_status"); assert.equal(failed.mutation_id, mutation_id);
  const draft = JSON.parse((await call("inspect_story_drafts", {world_id,draft_id})).content[0].text);
  assert.equal(draft.status, "submitting"); assert.equal(draft.version, 2); assert.equal(draft.payload.raw_text, raw_text);
  const status = (await call("inspect_commit_status", {world_id,mutation_id,kind:"story"})).structuredContent;
  assert.equal(status.status, "not_found");
  const saved = (await call("save_story_draft", {draft_id,expected_version:2})).structuredContent;
  assert.equal(saved.status, "saved"); assert.equal(saved.verified, true);
  await call("save_story_draft", {draft_id,expected_version:2});
  assert.equal((await readRowLibrary(env)).sessions.filter(s => s.id === `session-${mutation_id}`).length, 1);
});

test("v71 a lost database readback keeps the draft and reconciles an already committed save", async () => {
  const worker = await loadWorker(), env = makeEnv(), world_id = "world-mistport";
  const call = (name, args) => mcpCall(worker, env, "tools/call", { name, arguments: args });
  const pack = (await call("prepare_turn", {world_id})).structuredContent, raw_text = "艾拉拉抵达庭院。", mutation_id = "v71-lost-readback";
  const rejected = (await call("save_story_update", {...pack.save_workflow.expected_arguments, mutation_id, raw_text, current_scene:"未发生的剧情。", session_title:"抵达", changes:[]})).structuredContent;
  const draft_id = rejected.draft_id;
  await call("revise_story_draft", {draft_id,expected_version:1,patches:[{path:"current_scene",value:raw_text}]});
  const batch = env.DB.batch.bind(env.DB); let wrote = false, dropped = false;
  env.DB.batch = async statements => {
    if (wrote && !dropped && /^SELECT/i.test(statements[0].query)) { dropped = true; throw new Error("Readback connection lost after commit"); }
    const results = await batch(statements);
    if (/^(UPDATE|INSERT).*worldbook_heads/i.test(statements[0].query)) wrote = true;
    return results;
  };
  const unknown = (await call("save_story_draft", {draft_id,expected_version:2})).structuredContent;
  assert.equal(unknown.status, "commit_status_required"); assert.equal(unknown.written, null);
  assert.equal(JSON.parse((await call("inspect_story_drafts", {world_id,draft_id})).content[0].text).status, "submitting");
  assert.equal((await call("inspect_commit_status", {world_id,mutation_id,kind:"story"})).structuredContent.status, "committed_current");
  const retry = (await call("save_story_draft", {draft_id,expected_version:2})).structuredContent;
  assert.equal(retry.status, "already_saved"); assert.equal(retry.verified, true);
  assert.equal((await readRowLibrary(env)).sessions.filter(s => s.id === `session-${mutation_id}`).length, 1);
});
