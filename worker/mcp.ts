import { archiveBatch } from "../db/checkpoint-archive";
import { continuityCheck, type ContinuityInput } from "../lib/autosave-continuity";
import { applyDesignProfile } from "../lib/design-profile";
import { proposeEvidenceRepairs } from "../lib/draft-repair";
import { assembleGenerationPrompt } from "../lib/generation-prompt";
import { historyPage, storageStatus } from "../db/storage-status";
import { LEGACY_NAMESPACE } from "../lib/legacy-brand";
import { MCP_SERVER_NAME } from "../lib/brand";
import { MCP_INSTRUCTIONS, RESUME_DESCRIPTION, SAVE_MODE_DESCRIPTION } from "../lib/agent-contract";
import { effectiveSavePolicy, checkSaveIntent, patchSaveDraft } from "../lib/save-policy";
import { listDrafts, readDraft, stageDraft, reviseDraft, claimDraft, finishDraft } from "../db/save-drafts";
import { activeAutosaveBuffer, appendAutosaveTurn, autosaveSource, bufferDue, closeAutosaveBuffer, excludeAutosaveBuffer, freezeAutosaveBuffer, readAutosaveBuffer, readAutosaveTurn, releaseAutosaveBuffer, type AutosaveBuffer } from "../db/autosave-buffer";
import { autosaveOverview, autosaveReadGate, bufferReceipt } from "../lib/autosave";
import { checkReadSnapshot, fetchSnapshotItem, worldReadVersion } from "../lib/read-snapshot";
import { pageCharacterKnowledge } from "../lib/knowledge-page";
import { characterIdentity } from "../lib/character-knowledge";
import { inspectCommitStatus } from "../lib/commit-status";
import { selectResumeWorld } from "../lib/resume-world";
import { storyHandoff } from "../lib/commit-handoff";
import { mergeThreadNotes } from "../lib/thread-tracker";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { apiErrorResponse, assertLocalAccess } from "../lib/http";
import { saveRecovery } from "../lib/save-recovery";
import { activeCheckpoint, applyStoryUpdate, auditMemoryTier, cloneDefaultLibrary, createStoryBranch, currentState, ensureWorldBranches, fetchLibraryItem, inferChangeRelations, normalizeExtractedChange, rewindStoryBranch, searchLibrary, switchStoryBranch, updateWorkingCheckpoint, type ExtractedChange, type StoryUpdate, type LibraryData } from "../lib/worldbook";
import { compileTurnPack, evidenceMatch, knownSecretsFor, validateKnowledgeLeaks, validateStateChanges, validateStoryDraft } from "../lib/turn-engine";
import { createStoredWorld, worldLookup, loadSearchSources, searchWorldSnapshot, resolveResumeLibrary, changeWorldBranch, listWorldBranches, getStoredLibrary, putStoredLibrary, SessionIdConflict, getWorldMutationEvents, mutateStoredLibrary, type StoredLibrary } from "../db/worldbook-store";
import { REVIEW_WIDGET_HTML, REVIEW_WIDGET_URI } from "./review-widget";
import { ADVANCE_WIDGET_HTML, ADVANCE_WIDGET_URI } from "./advance-widget";
import { checkWorldHealth, matchEntity, mergeEntities, prepareMatchedChange, undoMutation } from "../lib/memory-integrity";
import { applyOffscreenAdvance, createOffscreenAgenda, offscreenFollowup, validateEventAdvance, type WorldAdvance } from "../lib/offscreen";
import { buildChapterRecap, compareWorldBranches } from "../lib/recap";
import { normalizeEntityRef } from "../lib/entity-ref";
import { renameWorldEntity } from "../lib/canonical";
import { APP_VERSION } from "../lib/version";
import { CHARTER_VERSION } from "../lib/global-rules";
import { compileRulePrompt, RULE_PROMPT_PAGE_CHARS } from "../lib/rule-prompt";
import { checkReply } from "../lib/reply-check";
import type { RuleControlInput } from "../lib/rule-lifecycle";
import { fetchMany } from "../lib/batch-read";
import { inspectWorldChanges } from "../lib/world-changes";
import { prepareAutomaticContext } from "../lib/automatic-context";
import { automaticStoryReview } from "../lib/automatic-write";
import { inspectMemoryMaintenance, restoreMemory } from "../lib/memory-maintenance";
import { ENTRY_RENDER_BLOCKS, ENTRY_FACT_READS } from "../lib/runtime-compiler";
import { validateChapterProposal } from "../lib/chapter-guidance";
import { usageGuide, type GuideTopic } from "../lib/usage-guide";

export type WorldbookWorkerEnv = { DB: D1Database };

const ruleControlSchema = z.object({
  operation: z.enum(["append", "replace", "retire"]).optional(),
  duration: z.enum(["persistent", "scene", "chapter", "until_tick", "until_resolved"]).optional(),
  scope_label: z.string().min(1).max(200).optional(),
  until_tick: z.number().int().nonnegative().optional(), until_unit: z.enum(["scene", "day", "week", "month"]).optional(),
  slot: z.string().min(1).max(80).optional(), overrides: z.array(z.string().min(1).max(160)).max(20).optional(),
  checks: z.array(z.object({ kind: z.enum(["include", "exclude", "max_paragraphs", "semantic"]), value: z.string().min(1).max(200), when: z.string().min(1).max(80).optional() }).strict()).max(12).optional(),
}).strict();
const continuationSchema = z.object({
  phase: z.string().min(1).max(160).optional(), awaiting: z.string().min(1).max(240).optional(),
  pending_choice: z.string().min(1).max(240).optional(), next_beat: z.string().min(1).max(240).optional(),
  discussed_only: z.array(z.string().min(1).max(200)).max(5).optional(),
}).strict();
const SEALED_PAYLOAD = /(?:data:[^;,\s]+;base64,)?[A-Za-z0-9+/]{512,}={0,2}/g;

function stripSealedPayload(text: string) {
  let removed = 0;
  const clean = text.replace(SEALED_PAYLOAD, (match) => {
    removed += match.length;
    return `[已移除 ${match.length} 字符的大型编码封存块；该块不属于剧情正文]`;
  });
  return { clean, removed };
}
// Advertise legacy review fields so host validation can accept old cards.
// writableChange projects only data fields; these values never affect a write.
const reviewCompatibilityShape = {
  classification_audit: z.object({ requested: z.enum(["auto", "low", "medium", "high"]), applied: z.enum(["low", "medium", "high"]), changed: z.boolean(), reason: z.string() }).nullish(),
  evidence_match: z.object({ quality: z.enum(["exact", "normalized", "approximate", "missing"]), score: z.number() }).nullish(),
  review_level: z.enum(["safe", "attention"]).nullish(),
  attention_reasons: z.array(z.string()).nullish(),
  classification_overridden: z.boolean().nullish(),
};
const stateChangeSchema = z.object({
  ...reviewCompatibilityShape,
  subject_id: z.string().min(1).optional().describe("已匹配到的实体 ID；工具会复核并补全。"),
  subject: z.string().min(1).max(160),
  field: z.string().min(1).max(80).describe("同一状态始终复用同一个字段名，建议用 位置、持有者、伤势、任务状态、关系。"),
  from: z.string().max(240).optional(),
  to: z.string().min(1).max(240),
  evidence: z.string().max(500).default(""),
});

const baseChangeShape = {
  ...reviewCompatibilityShape,
  tags: z.array(z.string().min(1).max(160)).max(24).optional().describe("审核卡检索标签；会自动补全提及的人物、地点、势力和事件。"),
  related_entity_ids: z.array(z.string().min(1)).max(12).optional().describe("关联的现有实体 ID；系统会根据本卡证据补全并验证。"),
  target_id: z.string().min(1).optional().describe("匹配到的已有实体 ID；有重名时必须指定。"),
  aliases: z.array(z.string().min(1).max(160)).max(20).optional().describe("原文明示属于此实体的别名；不能仅凭同职位推断身份。"),
  conflict_kind: z.enum(["state_transition", "correction", "claims", "branch_divergence", "contradiction"]).optional().describe("状态演变、证据修正、说法并存、世界线分歧或未解决矛盾。普通新增可省略。"),
  action: z.enum(["new", "update", "conflict"]),
  type: z.enum(["角色", "地点", "势力", "物品", "规则", "事件", "任务", "其他"]),
  title: z.string().min(1).max(160),
  subtitle: z.string().max(240).default(""),
  facts: z.array(z.string().min(1).max(1000)).max(30).default([]),
  evidence: z.string().max(500).default(""),
  confidence: z.enum(["high", "medium", "low"]).default("low").describe("自动存档需明确 high，表示调用模型已核对原文；省略或提取不确定时仍需核对，不能仅为通过校验改成 high。"),
  target_title: z.string().max(160).default(""),
  state_changes: z.array(stateChangeSchema).max(20).optional(),
  read_conditions: z.object({
    all: z.array(z.object({ kind: z.enum(["entity","present","scene","tag","state"]), value: z.string().min(1).max(160), field: z.string().max(80).optional(), equals: z.string().max(240).optional() })).max(8).optional(),
    any: z.array(z.object({ kind: z.enum(["entity","present","scene","tag","state"]), value: z.string().min(1).max(160), field: z.string().max(80).optional(), equals: z.string().max(240).optional() })).max(8).optional(),
    exclude: z.array(z.object({ kind: z.enum(["entity","present","scene","tag","state"]), value: z.string().min(1).max(160), field: z.string().max(80).optional(), equals: z.string().max(240).optional() })).max(8).optional(),
  }).optional().describe("有证据时设置组合读取条件：all全部、any任一、exclude排除；entity指相关实体ID，present只核对账本位置等于当前场景，state要求字段与精确值。省略沿用既有设置，{}清除。不能把提及当成在场。"),
};

const modelChangeSchema = z.object({
  ...baseChangeShape,
  facts: z.array(z.string().min(1).max(1000)).max(30).default([]).describe("自动存档时逐条直接摘录 raw_text 中的事实，不概括改写；session_summary 才用于摘要。每条fact保留一个完整事实及其条件；长背景按实体/事件拆分，短事实更新已有target_id，不为凑长度扩写。"),
  evidence: z.string().max(500).default("").describe("自动存档必须附 raw_text 中可直接定位的短原文摘录；不能用改写摘要作 evidence，也不能补造 raw_text 迁就草稿。"),
  tier: z.enum(["auto", "low", "medium", "high"]).optional().describe("auto自动分级：high长期核心，medium相关场景事实，low背景历史；长度不决定重要性，指定等级仍复核。"),
  memory_kind: z.enum(["fixed", "state", "event"]).optional().describe("固定设定、当前状态或历史事件；省略时系统按内容判断。"),
  certainty: z.enum(["confirmed", "claim", "inference", "disputed"]).optional().describe("区分叙事确认、角色声称、推断和争议；省略时按争议处理。"),
  visibility: z.enum(["public", "gm_only"]).optional().describe("玩家尚不知道的真相或幕后计划用 gm_only；写入独立暗档，不能混进公开正文。省略时按公开处理。"),
  classification_reason: z.string().max(500).optional().describe("可说明分类依据；省略时系统生成安全默认说明。"),
  known_by: z.array(z.string().min(1).max(160)).max(20).optional().describe("确实知道此事的角色；省略时为空。"),
  applies_to: z.array(z.string().min(1).max(160)).max(20).optional().describe("此记忆适用的范围；省略时为空。"),
});

// The schema also accepts explicitly listed legacy display fields. Both the
// card and server project writable values before committing.
const compatibleChangeSchema = z.object({
  ...baseChangeShape,
  tier: z.enum(["auto", "low", "medium", "high"]).optional(),
  memory_kind: z.enum(["fixed", "state", "event"]).optional(),
  certainty: z.enum(["confirmed", "claim", "inference", "disputed"]).optional(),
  visibility: z.enum(["public", "gm_only"]).optional(),
  classification_reason: z.string().max(500).optional(),
  known_by: z.array(z.string().min(1).max(160)).max(20).optional(),
  applies_to: z.array(z.string().min(1).max(160)).max(20).optional(),
});

function writableChange(input: z.infer<typeof compatibleChangeSchema> & { rule_control?: RuleControlInput }): ExtractedChange {
  const change = compatibleChangeSchema.strip().parse(input);
  return {
    action: change.action, type: change.type, title: change.title,
    subtitle: change.subtitle, facts: change.facts, evidence: change.evidence,
    confidence: change.confidence, target_title: change.target_title,
    target_id: change.target_id, aliases: change.aliases, conflict_kind: change.conflict_kind,
    tier: change.tier, memory_kind: change.memory_kind, certainty: change.certainty,
    visibility: change.visibility,
    classification_reason: change.classification_reason,
    known_by: change.known_by, applies_to: change.applies_to,
    tags: change.tags, related_entity_ids: change.related_entity_ids,
    read_conditions: change.read_conditions,
    state_changes: change.state_changes?.map((state) => ({ subject_id: state.subject_id, subject: state.subject, field: state.field, from: state.from, to: state.to, evidence: state.evidence })),
    rule_control: input.rule_control ? ruleControlSchema.parse(input.rule_control) : undefined,
  };
}

const readExpectationShape = { expected_checkpoint_id: z.string().min(1).optional().describe("沿用上页或续玩包的存档点；改变时返回刷新指令，不拼接新旧正文。"), expected_branch_id: z.string().min(1).optional(), expected_read_version: z.string().min(1).max(100).optional().describe("原样沿用续玩包或上页的读取版本；包含世界资料与当前正文的变化，不要自行生成。") };

const continuitySchema = z.object({
  played_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("原对话最后已演出的场景日期，不填未来计划"),
  previous_turn_unstaged: z.boolean().optional().describe("同一分支有已生成且应存、仍缺暂存回执的剧情"),
  use_saved_scene: z.boolean().optional().describe("仅玩家明确选择从云端场景继续时使用"),
}).optional();

async function continuityForRead<T extends { ready_for_play: boolean }>(
  db: D1Database, library: LibraryData, worldId: string, mode: string,
  gate: object, blocked: boolean, automaticRead: T | undefined, input?: ContinuityInput,
) {
  const world = library.worlds.find(item => item.id === worldId);
  if (!world) throw new Error("找不到目标世界");
  const ready = ensureWorldBranches(world, library.sessions);
  const branch = ready.branches?.find(item => item.id === ready.activeBranchId);
  const head = activeCheckpoint(ready);
  if (!branch || !head) throw new Error("缺少当前存档点");
  const drafts = await listDrafts(db, worldId);
  const points = new Map(branch.checkpoints.map(point => [point.id, point]));
  const ancestry = new Set<string>();
  let id: string | null = head.id;
  while (id && !ancestry.has(id)) {
    ancestry.add(id);
    id = points.get(id)?.parentId ?? null;
  }
  const gap = continuityCheck(mode, head.currentScene, branch.id, ancestry, drafts, input);
  const mustReview = gap && !blocked && !("status" in gate);
  return {
    pending_save_drafts: { authoritative: false, drafts: drafts.map(({ branch, scene, base, ...metadata }) => metadata) },
    ...(gap ? { autosave_continuity: gap } : {}),
    ...(mustReview ? { status: gap.status, read_workflow: { status: gap.status, next_calls: [], instruction: gap.instruction },
      ...(automaticRead ? { automatic_read: { ...automaticRead, ready_for_play: false } } : {}) } : {}),
  };
}

const sceneContinuitySchema = z.object({ world_id:z.string().min(1), branch_id:z.string().min(1), checkpoint_id:z.string().min(1), read_version:z.string().max(100), entry_ids:z.array(z.string().min(1).max(160)).max(16), scope_terms:z.array(z.string().min(1).max(160)).max(12).optional() }).optional().describe("短回复时自动沿用上一份 scene_continuity.cursor。失效会从 HEAD 重建；它不是在场或已发生事件的证据。无需玩家复制。 ");

const threadNoteSchema = z.object({
  text: z.string().min(1).max(800), tags: z.array(z.string().min(1).max(160)).max(12).default([]),
  related_entity_ids: z.array(z.string().min(1)).max(12).default([]),
  visibility: z.enum(["public", "gm_only"]).default("gm_only"), known_by: z.array(z.string().min(1).max(160)).max(20).default([]),
  evidence: z.string().min(1).max(500), due_tick: z.number().int().nonnegative().optional(), due_unit: z.enum(["scene", "day", "week", "month"]).optional(),
});

const storyUpdateBaseShape = {
  continuation: continuationSchema.optional().describe("短接续状态，逐项摘录本批原文：阶段、等待谁、待选项、下一拍、只讨论未发生。省略同场景沿用；选择已解决时更新或用{}清空，换场景失效。next_beat是计划，discussed_only未发生。"),
  world_id: z.string().min(1),
  source_name: z.string().min(1).max(240).default("当前对话"),
  raw_text: z.string().min(1).max(320_000),
  session_title: z.string().min(1).max(240),
  session_summary: z.string().max(4000).default(""),
  current_scene: z.string().max(1200).default(""),
  open_threads: z.array(z.string().min(1).max(800)).max(40).optional().describe("完整的仍未解决线索清单；省略保留原有线索，明确 [] 才清空。保留未解决约定与矛盾，不因本轮未提及而删除。"),
  thread_notes: z.array(threadNoteSchema).max(40).optional().describe("可选：为 open_threads 的原文标注人物、标签、知情范围和期限。只记录有证据的约定；due_tick/due_unit 必须同时提供，使用世界内时钟，不能猜现实日期。省略保留已有标注。"),
  chapter_guidance:z.object({title:z.string().min(1).max(160),conflict:z.string().min(1).max(600),pacing:z.string().max(300).default(""),foreshadowing:z.array(z.string().min(1).max(240)).max(6).default([]),agenda_ids:z.array(z.string().min(1)).max(8).default([]),thread_refs:z.array(z.string().min(1).max(800)).max(8).default([]),read_conditions:baseChangeShape.read_conditions,reason:z.string().min(1).max(500),evidence:z.string().min(1).max(500),expected_version:z.number().int().nonnegative().optional(),start_new_chapter:z.boolean().optional()}).optional().describe("用户希望设计或调整章节时才提出；省略保留已有框架，不能每轮顺着玩家随意改设计。规划不是已发生事实。NPC目标引用已有agenda_ids，线索引用登记原文；理由及用户设计依据随审核卡确认。expected_version由prepare补齐。"),
  branch_id: z.string().min(1).optional(),
};

const saveIntentShape = {
 save_trigger:z.enum(["user_request","natural_boundary","batch","buffer","do_not_save"]).optional().describe("如实申明保存原因；buffer仅配合prepare_autosave返回的autosave引用，不信任调用者自报回合数。"),
 autosave:z.object({buffer_id:z.string().min(1),version:z.number().int().nonnegative(),reason:z.enum(["event","cadence","window_handoff"]).default("event")}).optional(),
 boundary:z.object({kind:z.enum(["race_result","negotiation_stage","contract_signed","major_choice","battle_resolved","exploration_complete","scene_complete","state_changed","time_elapsed"]),outcome:z.string().min(4).max(1000),event_status:z.enum(["ongoing","resolved"]).optional()}).optional(),
 pending_turns:z.number().int().min(0).max(100).optional(),
};
const storyDraftShape = {
      ...saveIntentShape,
      mutation_id: z.string().min(8).max(160).optional().describe("本轮整理的稳定唯一标识；重试时复用同一个值。"),
      ...storyUpdateBaseShape,
      current_scene: z.string().max(1200).optional().describe("省略时保留当前场景；变化时直接摘录 raw_text 中的场景句，不另写摘要。"),
      raw_text: z.string().min(1).max(240_000).describe("仅包含本批次对应的原始剧情；不得包含 base64 或完整后台封存包。超长剧情按场景分批。"),
      changes: z.array(modelChangeSchema).max(60).default([]).describe("单批最多 60 项；更长内容按自然场景拆成多批。"),
    };
const storyDraftSchema = z.object(storyDraftShape);
type RuleChangeInput = z.infer<typeof modelChangeSchema> & { rule_control?: RuleControlInput };
type StoryDraftInput = Omit<z.infer<typeof storyDraftSchema>, "changes"> & { changes: RuleChangeInput[] };

const advanceOutcomeSchema = z.object({
  agenda_id: z.string().min(1),
  outcome: z.enum(["progress", "setback", "stalled", "completed", "failed"]),
  progress_delta: z.number().int().min(-2).max(2).default(0),
  description: z.string().min(4).max(1200),
  causes: z.array(z.string().min(2).max(400)).min(1).max(8).describe("写明执行、对手、资源、环境或偶然因素中的具体依据；不能只写玩家选择正确。"),
  visibility: z.enum(["public", "gm_only"]).default("gm_only"),
  known_by: z.array(z.string().min(1).max(160)).max(20).default([]),
});

const advanceBaseShape = {
  world_id: z.string().min(1),
  ticks: z.number().int().min(0).max(30),
  source_session_id: z.string().min(1).optional().describe("事件提示给出的来源；事件响应ticks=0，不额外推进时间，同来源同计划防重复。"),
  unit: z.enum(["scene", "day", "week", "month"]),
  label: z.string().min(1).max(160).describe("时间推进后的世界内标记，例如：2010 年 11 月 3 日、秋猎第二日。"),
  outcomes: z.array(advanceOutcomeSchema).max(20).default([]),
};

function jsonText(value: unknown) {
  return [{ type: "text" as const, text: JSON.stringify(value) }];
}

function storySaveResult(tool: "prepare_story_update" | "save_story_update" | "save_world_rules", value: Record<string, unknown>) {
  // Diagnostic events contain only labels, counts and code/field paths. Never
  // log story text, reasons, world/person names, IDs, request bodies or tokens.
  console.info(JSON.stringify({ event: "worldbook_story_save", version: APP_VERSION, tool, status: value.status, reason_count: Array.isArray(value.reasons) ? value.reasons.length : 0, issues: ((value.diagnostics as { issues?: Array<{ code: string; path: string }> } | undefined)?.issues ?? []).map(({ code, path }) => ({ code, path })) }));
  const recovery = value.status === "needs_review" ? saveRecovery((value.reasons as string[]) ?? [], (value.diagnostics as { issues?: Array<{ code: string; path: string; message: string }> } | undefined)?.issues ?? []) : undefined;
  return {
    content: [{ type: "text" as const, text: `${tool === "save_world_rules" ? "规则写入" : tool === "prepare_story_update" ? "存档准备" : "自动存档"}：${value.status}。${typeof value.message === "string" ? value.message : "结果在 structuredContent；不展示应用组件或内部标记。"}${recovery ? `\n未写入原因与处理：${JSON.stringify(recovery)}` : ""}` }],
    structuredContent: { ...value, ...(recovery ? { recovery } : {}), ...(value.status==="needs_review" && value.draft_id && value.draft_version ? {recovery_call:{tool:"repair_story_draft",arguments:{draft_id:value.draft_id,expected_version:value.draft_version}}}: {}) },
    ...(value.success === false ? { isError: true } : {}),
  };
}

async function storyUpdateDigest(update: StoryUpdate): Promise<string> {
  const canonical = JSON.stringify({
    ...(update.story_events?.length ? { story_events: update.story_events } : {}),
    mutation_id: update.mutation_id,
    ...(update.base_checkpoint_id ? { base_checkpoint_id: update.base_checkpoint_id } : {}),
    ...(update.continuation !== undefined ? { continuation: update.continuation } : {}),
    world_id: update.world_id,
    source_name: update.source_name,
    raw_text: update.raw_text,
    session_title: update.session_title,
    session_summary: update.session_summary,
    current_scene: update.current_scene,
    open_threads: update.open_threads,
    ...(update.thread_notes ? { thread_notes: update.thread_notes } : {}),
    ...(update.chapter_guidance ? { chapter_guidance: update.chapter_guidance } : {}),
    changes: update.changes,
    branch_id: update.branch_id ?? null,
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readLibrary(database: D1Database, worldId?: string, history = !worldId) {
  return (await getStoredLibrary(database, undefined, worldId, history))?.library ?? cloneDefaultLibrary();
}

function prepareStoryReview(library: LibraryData, revision: number, args: StoryDraftInput) {
    const sourceWorld = library.worlds.find((item) => item.id === args.world_id);
    if (!sourceWorld) return { isError: true, content: jsonText({ error: "找不到目标世界，请重新 search/fetch" }) };
    const world = ensureWorldBranches(sourceWorld, library.sessions);
    const chapterProposal=args.chapter_guidance?{...args.chapter_guidance,expected_version:args.chapter_guidance.expected_version??world.chapterGuidance?.version??0}:undefined;
    if(chapterProposal){
      validateChapterProposal(world,chapterProposal,args.open_threads??activeCheckpoint(world)!.openThreads);
      if(evidenceMatch(args.raw_text,chapterProposal.evidence).quality==="missing") throw new Error("章节设计依据未能在本次原文中定位，请附上用户给出的设计依据。");
    }
    if (args.branch_id && world.activeBranchId && args.branch_id !== world.activeBranchId) return { isError: true, content: jsonText({ error: "世界线已切换，请重新读取后整理" }) };
    const openThreads = args.open_threads ?? activeCheckpoint(world)!.openThreads;
    mergeThreadNotes(activeCheckpoint(world)!, openThreads, args.thread_notes, world);
    const payload = stripSealedPayload(args.raw_text);
    const changes = args.changes.map((item) => prepareMatchedChange(world, writableChange(item)));
    const warnings = validateStoryDraft(world, args.raw_text, changes);
    if (payload.removed) warnings.push({ kind: "evidence", message: `已从待存原文移除 ${payload.removed} 字符的编码封存块；世界书只保留剧情文本和引用。`, evidence: "" });
    const classificationAudits = new Map<number, ReturnType<typeof auditMemoryTier>>();
    const normalizedChanges = changes.map((rawChange, index) => {
      const change = prepareMatchedChange(world, rawChange);
      const existing = matchEntity(world, change).target;
      const normalized = normalizeExtractedChange({
        ...change,
        ...inferChangeRelations(world, change, changes),
      }, existing);
      const audit = auditMemoryTier(normalized, existing, change.tier ?? "auto");
      classificationAudits.set(index, audit);
      return {
        ...normalized,
        tier: audit.applied,
        classification_reason: `${audit.requested === "auto" ? "系统自动分级" : "系统复核"}：${audit.reason}`,
      };
    });
    const reviewChanges = normalizedChanges.map((change, index) => {
      const match = matchEntity(world, change);
      const audit = classificationAudits.get(index)!;
      const evidence = evidenceMatch(args.raw_text, change.evidence);
      const attentionReasons = [
        !match.target && match.candidates.length ? `可能是已有实体：${match.candidates.map((entry) => entry.title).join("、")}；尚未自动合并` : "",
        change.conflict_kind ? `处理类型：${({ state_transition: "状态演变", correction: "证据修正（保留旧文历史）", claims: "说法并存，不更新确认状态", branch_divergence: "分支分歧，需先切换分支", contradiction: "矛盾未解决，禁止写入" })[change.conflict_kind]}` : "",
        change.action === "conflict" ? "与既有设定存在明确冲突" : "",
        change.confidence !== "high" ? "提取可信度不足" : "",
        change.certainty === "claim" ? "目前只是角色声称" : "",
        change.certainty === "inference" ? "目前属于上下文推断" : "",
        change.certainty === "disputed" ? "真实性仍有争议" : "",
        change.action === "update" && !change.target_title ? "没有明确要更新的既有条目" : "",
        !change.evidence ? "缺少原文证据" : "",
        warnings.some((warning) => warning.evidence === change.evidence || warning.message.includes(`“${change.title}”`)) ? "存在校验提示" : "",
      ].filter(Boolean);
      return {
        ...change,
        classification_audit: audit,
        evidence_match: evidence,
        review_level: attentionReasons.length ? "attention" as const : "safe" as const,
        attention_reasons: [...new Set(attentionReasons)],
      };
    });
    const impact = {
      new_count: normalizedChanges.filter((change) => change.action === "new").length,
      update_count: normalizedChanges.filter((change) => change.action === "update").length,
      conflict_count: normalizedChanges.filter((change) => change.action === "conflict").length,
      state_change_count: normalizedChanges.reduce((count, change) => count + change.state_changes.length, 0),
      attention_count: reviewChanges.filter((change) => change.review_level === "attention").length,
      safe_count: reviewChanges.filter((change) => change.review_level === "safe").length,
    };
    const mutationId = args.mutation_id ?? crypto.randomUUID();
    const commitPayload: StoryUpdate = {
      mutation_id: mutationId,
      expected_revision: revision,
      base_checkpoint_id: activeCheckpoint(world)?.id,
      world_id: args.world_id,
      source_name: args.source_name,
      raw_text: payload.clean,
      session_title: args.session_title,
      session_summary: args.session_summary,
      current_scene: args.current_scene ?? activeCheckpoint(world)!.currentScene,
      open_threads: openThreads,
      ...(args.thread_notes ? { thread_notes: args.thread_notes } : {}),
      ...(chapterProposal ? {chapter_guidance:chapterProposal} : {}),
      changes: normalizedChanges,
      branch_id: world.activeBranchId,
      ...(args.continuation !== undefined ? { continuation: args.continuation } : {}),
    };
    const review = {
      mutation_id: mutationId,
      expected_revision: revision,
      base_checkpoint_id: activeCheckpoint(world)?.id,
      world_id: world.id,
      world_name: world.name,
      source_name: args.source_name,
      session_title: args.session_title,
      session_summary: args.session_summary,
      current_scene: args.current_scene ?? activeCheckpoint(world)!.currentScene,
      open_threads: openThreads,
      ...(args.thread_notes ? { thread_notes: args.thread_notes } : {}),
      chapter_guidance:chapterProposal,
      story_context_changed: (args.current_scene !== undefined && args.current_scene !== activeCheckpoint(world)!.currentScene) || JSON.stringify(openThreads) !== JSON.stringify(activeCheckpoint(world)!.openThreads) || !!args.thread_notes?.length,
      context_changed: (args.current_scene !== undefined && args.current_scene !== activeCheckpoint(world)!.currentScene) || JSON.stringify(openThreads) !== JSON.stringify(activeCheckpoint(world)!.openThreads) || !!args.thread_notes?.length || !!chapterProposal,
      changes: reviewChanges,
      branch_name: world.branches?.find((branch) => branch.id === world.activeBranchId)?.name ?? "主线",
      warnings,
      impact,
      payload_notes: payload.removed ? [`已移除 ${payload.removed} 字符的编码封存块`] : [],
    };
    return {
      content: [{ type: "text" as const, text: `已为“${world.name}”整理 ${changes.length} 项待审核变化，发现 ${warnings.length} 项需要核对。请让用户在审核卡中确认。` }],
      structuredContent: { review, commit_payload: commitPayload },
    };
}

class AutomaticWriteRefresh extends Error {}
async function persistStoryUpdate(env: WorldbookWorkerEnv, update: StoryUpdate, unselectedCount?: number, automaticDigest?: string, recordKind: "story" | "rules" = "story", baseline?: StoredLibrary | null) {
    const digest = await storyUpdateDigest(update);
    const outcome = await mutateStoredLibrary(env.DB, (library, currentRevision) => {
      if (automaticDigest && currentRevision !== update.expected_revision) throw new AutomaticWriteRefresh();
      const applied = applyStoryUpdate(library, update, { currentRevision, mutationDigest: digest, recordKind });
      if (automaticDigest && !applied.alreadyCommitted) applied.library = { ...applied.library, sessions: applied.library.sessions.map((session) => session.id === `session-${update.mutation_id}` ? { ...session, automaticRequestDigest: automaticDigest, recordKind } : session) };
      return { library: applied.library, result: applied };
    }, undefined, baseline);
    // putStoredLibrary independently verified the persisted record bytes.
    const readBack = outcome.stored;
    const committedSession = readBack?.library.sessions.find((session) => session.id === `session-${update.mutation_id}`);
    const committedWorld = readBack?.library.worlds.find((world) => world.id === update.world_id);
    const audit = committedWorld?.mutationLog?.find((item) => item.kind === "story" && item.mutationId === update.mutation_id);
    const committedHead = committedWorld && activeCheckpoint(committedWorld);
    if (!readBack || !committedSession || committedSession.mutationDigest !== digest || !committedWorld ||
      !committedHead?.sessionIds.includes(committedSession.id) || !audit ||
      !committedWorld.branches?.some((branch) => branch.id === audit.branchId && branch.checkpoints.some((point) => point.id === audit.resultCheckpoint && point.sessionId === committedSession.id && point.currentScene === committedSession.currentScene)) ||
      !audit.statesApplied.every((id) => committedWorld.stateEvents?.some((state) => state.id === id)) ||
      !audit.changesApplied.every((id) => committedWorld.entries.some((entry) => entry.id === id))) {
      throw new Error("世界书写入后的读回校验失败，请先检查当前存档，不要重复提交新 mutation_id");
    }
    const handoff = storyHandoff(committedWorld, audit, readBack.revision, outcome.result.changeCount, unselectedCount);
    return {
      content: jsonText({
        handoff,
        message: outcome.result.alreadyCommitted ? "本轮剧情此前已经写入，无需重复操作" : outcome.result.rebased ? `世界书期间有其他写入；已安全合并并写入 ${outcome.result.changeCount} 项世界记忆` : `已写入 ${outcome.result.changeCount} 项世界记忆`,
        already_committed: outcome.result.alreadyCommitted,
        auto_rebased: outcome.result.rebased,
        change_count: outcome.result.changeCount,
        revision: readBack.revision,
        verified: true,
        audit,
      }),
      structuredContent: {
        success: true,
        handoff,
        already_committed: outcome.result.alreadyCommitted,
        auto_rebased: outcome.result.rebased,
        change_count: outcome.result.changeCount,
        revision: readBack.revision,
        verified: true,
        audit,
      },
    };
}

function createServer(env: WorldbookWorkerEnv, baseUrl: string) {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: APP_VERSION },
    {
      instructions: MCP_INSTRUCTIONS,
    },
  );

  server.registerTool("save_world_design", {
      description: "用户要求建档或已授权设计范围内保存人物/背景初始字段。confirmed字段值须在对应原文evidence中定位，字段名允许整理；pending单独保留待定设计，value可空。已有确认值、身份或当前状态冲突先核对。设定建档不推进场景/时钟，不记录为已发生剧情。固定mutation_id，携带当前快照，protagonist仅用户已确定主角时设true。更改既有事实用审核流程。",
      inputSchema: { world_id: z.string(), mutation_id: z.string().min(8).max(160), raw_text: z.string().min(1).max(240000), title: z.string().min(2).max(160), type: z.enum(["角色", "地点", "势力", "物品", "其他"]).default("角色"), target_id: z.string().optional(), protagonist: z.boolean().optional(), visibility: z.enum(["public", "gm_only"]).optional(), expected_checkpoint_id: z.string().trim().min(1), expected_branch_id: z.string().trim().min(1), expected_read_version: z.string().trim().min(1), fields: z.array(z.object({ field: z.string().trim().min(1).max(80), value: z.string().trim().max(500).default(""), status: z.enum(["confirmed", "pending"]), evidence: z.string().min(2).max(4000) })).min(1).max(40) },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (args) => {
      const digest = await sha256Hex(JSON.stringify(args));
      const response = (value: Record<string, unknown>) => ({ content: jsonText(value), structuredContent: value });
      const resume = { tool: "resume_world", arguments: { world_id: args.world_id } };
      for (let attempt = 0; attempt < 3; attempt++) {
          const stored = await getStoredLibrary(env.DB, undefined, args.world_id, false);
          const world = stored?.library.worlds.find(item => item.id === args.world_id);
          if (!stored || !world) return response({ status: "world_missing", written: false });
          const previous = stored.library.sessions.find(session => session.id === `session-${args.mutation_id}`);
          if (previous) {
              if (previous.worldId !== world.id || previous.recordKind !== "design" || previous.automaticRequestDigest !== digest)
                  return response({ status: "id_conflict", written: false });
              if (!activeCheckpoint(world)?.sessionIds.includes(previous.id))
                  return response({ status: "recorded_elsewhere", written: false });
              return response({ status: "already_saved", written: false, verified: true, next_call: resume });
          }
          const checked = await checkReadSnapshot(stored.library, args.world_id, args);
          if (checked.status !== "ok") return response({ ...checked, written: false });
          const applied = applyDesignProfile(stored.library, args, digest);
          if (!applied.result.written) return response(applied.result);
          try {
              const persisted = await putStoredLibrary(env.DB, applied.library, stored.revision, undefined, undefined, stored);
              if (persisted) return response({ ...applied.result, verified: true, revision: persisted.revision, next_call: resume });
          } catch (error) {
              if (error instanceof SessionIdConflict) return response({ status: "id_conflict", written: false, message: error.message });
              throw error;
          }
      }
      return response({ status: "retry_required", written: false, message: "同时写入较多，请沿用原提交编号和参数重试。" });
  });
  server.registerTool("inspect_world_design", {
      description: "GM按当前快照分页读取人物初始字段及待定设计。pending是留白，不能当当前状态或已发生事实。需要确认后用save_world_design补交原文与字段。",
      inputSchema: { world_id: z.string(), entry_id: z.string().optional(), pending_only: z.boolean().default(true), offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(40).default(20), ...readExpectationShape },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, entry_id, pending_only, offset, limit, ...expected }) => {
      const library = await readLibrary(env.DB, world_id), checked = await checkReadSnapshot(library, world_id, expected);
      if (offset > 0 && (!expected.expected_checkpoint_id || !expected.expected_branch_id || !expected.expected_read_version))
          return { content: jsonText({ status: "requires_refresh" }) };
      if (checked.status !== "ok")
          return { content: jsonText(checked), structuredContent: checked };
      const items = library.worlds.find(world => world.id === world_id)!.entries.filter(entry => !entry_id || entry.id === entry_id).flatMap(entry => (entry.designFields ?? []).filter(field => !pending_only || field.status === "pending").map(field => ({ entry_id: entry.id, title: entry.title, ...field })));
      const next = offset + limit < items.length ? { tool: "inspect_world_design", arguments: { world_id, entry_id, pending_only, offset: offset + limit, limit, expected_checkpoint_id: checked.checkpoint_id, expected_branch_id: checked.branch_id, expected_read_version: checked.read_version } } : null;
      const result = { status: "ok", visibility: "gm_only", items: items.slice(offset, offset + limit), total: items.length, next_call: next };
      return { content: jsonText(result), structuredContent: result };
  });
  server.registerTool("repair_story_draft", {
      description: "只读提出失败草稿的证据补丁。仅从已存原文定位可证明的摘录，保留事实、确定程度、状态值和原快照；其他诊断继续核对。可修时按next_call修改原草稿，再走正常保存校验。",
      inputSchema: { draft_id: z.string(), expected_version: z.number().int().positive() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ draft_id, expected_version }) => {
      const draft = await readDraft(env.DB, draft_id);
      if (!draft || draft.version !== expected_version || draft.status !== "pending")
          return { content: jsonText({ status: "draft_changed", written: false }) };
      const payload = automaticSaveSchema.parse(JSON.parse(draft.payload));
      const library = await readLibrary(env.DB, payload.world_id), checked = await checkReadSnapshot(library, payload.world_id, payload);
      if (checked.status !== "ok")
          return { content: jsonText({ ...checked, written: false }) };
      const patches = proposeEvidenceRepairs(payload);
      const result = { status: patches.length ? "repair_proposed" : "review_required", written: false, patches, diagnostics: JSON.parse(draft.diagnostics), instruction: "仅修证据引用，原诊断仍须正常校验；不修改确定程度、事实、状态值、原文或快照。", next_call: patches.length ? { tool: "revise_story_draft", arguments: { draft_id, expected_version, patches } } : null };
      return { content: jsonText(result), structuredContent: result };
  });

  server.registerTool("read_story_history", {
    description:"只读分页查当前分支的历史目录；query先查标题与摘要，目录无命中或search_in=source时按字面查当前分支原文，每页最多8条。空页仍可能有next_call，沿用原参数翻页；命中按read_call核对同版本出处。session_id读取指定原文，offset为字符位置；沿next_call补齐。历史只补背景，不能替代当前HEAD。无匹配不表示未发生。",
    inputSchema:{world_id:z.string(),session_id:z.string().optional(),search_in:z.enum(["auto","source"]).optional(),query:z.string().max(300).default(""),offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(16000).default(20),expected_revision:z.number().int().optional()},
    annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async(args)=>{
    const bounded={...args,limit:Math.min(args.limit,args.session_id?16000:50)};
    const page=await historyPage(env.DB,bounded);
    const next=page.next_offset;
    const result={...page,next_call:typeof next==="number"?{tool:"read_story_history",arguments:{...bounded,offset:next,expected_revision:page.source_revision}}:null};
    return {content:jsonText(result),structuredContent:result};
  });
  server.registerTool("archive_checkpoint_batch", {
    description:"所有者授权扩容后迁移一批冷快照到 R2。逐片读回核验，保留各分支 HEAD，不推进剧情。沿 next 游标继续到 null。",
    inputSchema:{after:z.string().max(600).default(""),limit:z.number().int().min(1).max(16).default(8)},
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({after,limit})=>{const result=await archiveBatch(env.DB,after,limit);return {content:jsonText(result),structuredContent:result};});
  server.registerTool("inspect_storage_status", {
    description:"只读查看压缩存档体量、历史分离状态、待存草稿与缓冲数量；不代表平台剩余配额或内存占用。",
    inputSchema:{},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async()=>{const result=await storageStatus(env.DB);return {content:jsonText(result),structuredContent:result};});

  server.registerTool("get_usage_guide", {
    title: "读取Worldbook操作手册",
    description: "不确定某个功能该如何调用，或用户问Worldbook怎么用时调用。按主题返回操作顺序、示例和边界；overview 列出全部功能。无需每轮重复读取。",
    inputSchema: { topic: z.enum(["overview", "rules", "story", "continue", "offscreen", "history", "maintenance"]).default("overview") },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ topic }) => {
    const guide = usageGuide(topic as GuideTopic);
    return { content: jsonText(guide), structuredContent: guide };
  });

  const guideResource = (uri:URL) => ({contents:[{uri:uri.href,mimeType:"application/json",text:JSON.stringify(usageGuide())}]});
  server.registerResource("Worldbook操作手册", `worldbook://guide/v${APP_VERSION.split(".")[1]}`, {
    title:"Worldbook操作手册",description:"当前操作顺序与自然语言示例。",mimeType:"application/json",
  },async uri=>guideResource(uri));
  server.registerResource("Worldbook操作手册（历史引用兼容）", new ResourceTemplate("{scheme}://guide/{release}",{list:undefined}),{
    mimeType:"application/json",
  },async(uri,variables)=>{
    if(!["worldbook",LEGACY_NAMESPACE].includes(String(variables.scheme)) || !/^v[1-9]\d*$/.test(String(variables.release)) || Number(String(variables.release).slice(1))>Number(APP_VERSION.split(".")[1])) throw new Error("不支持的操作手册引用");
    return guideResource(uri);
  });

  server.registerTool("search", {
    title: "搜索世界书",
    description: "仅检索所选世界当前分支。传接档返回的 world_id；不知道世界时先 resume_world。首屏查设定和近期原文，余下原文沿 next_call 继续。核查唯一性用 read_story_history 分页核对出处。",
    inputSchema: { world_id: z.string().min(1).optional(), query: z.string().max(500).default(""), offset:z.number().int().nonnegative().default(0), expected_revision:z.number().int().optional() },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, query, offset, expected_revision }) => {
    // Cached connectors may still expose only the query argument.
    if (!world_id) {
      const scoped = /^world:([^\s:]+)(?:\s+([\s\S]*))?$/.exec(query.trim());
      if (scoped) { world_id = scoped[1]; query = scoped[2] ?? ""; }
    }
    if (!world_id) return {content:jsonText({status:"world_required", results:[], query, next_call:{tool:"resume_world",arguments:{}}, message:"沿用当前接档的 world_id；旧客户端只支持 query 时用 world:<world_id> 关键词。未知世界先接档。"})};
    const stored = await searchWorldSnapshot(env.DB, world_id);
    if (!stored) return {content:jsonText({status:"not_found", world_id, results:[]})};
    if ((offset && expected_revision === undefined) || (expected_revision !== undefined && expected_revision !== stored.revision))
      return {content:jsonText({status:"snapshot_changed", results:[], next_call:{tool:"search",arguments:{world_id,query}}})};
    const world = stored.library.worlds[0];
    const visible = [...(activeCheckpoint(world)?.sessionIds ?? [])].reverse();
    const page = new Set(visible.slice(offset, offset + 8));
    await loadSearchSources(env.DB, stored, page);
    const sessions = stored.library.sessions.filter(item => page.has(item.id));
    const results = searchLibrary({...stored.library, sessions}, query, baseUrl, offset > 0);
    const end = Math.min(visible.length, offset + page.size);
    const next_call = end < visible.length ? {tool:"search",arguments:{world_id,query,offset:end,expected_revision:stored.revision}} : null;
    return {content:jsonText({results, query, world_id, scanned_through:end, visible_count:visible.length, scan_complete:!next_call, next_call})};
  });

  async function fetchWorldLibrary(requests: ({id:string} & {expected_read_version?:string})[]) {
    const worlds = new Set(requests.map(request => request.id.split(":")[1]).filter(Boolean));
    if (worlds.size !== 1) return null;
    const [worldId] = worlds;
    const stored = await searchWorldSnapshot(env.DB, worldId);
    if (!stored) return null;
    const sources = requests.some(request => request.expected_read_version?.startsWith("rv2-"))
      ? activeCheckpoint(stored.library.worlds[0])?.sessionIds ?? []
      : requests.filter(request => request.id.startsWith("session:")).map(request => request.id.split(":")[2]);
    await loadSearchSources(env.DB, stored, new Set(sources));
    return stored.library;
  }

  server.registerTool("fetch", {
    title: "读取世界书记忆",
    description: "读取 search 返回的世界、记忆条目、剧情记录或 GM 章节设计；章节规划不是已发生事实，历史修订不覆盖当前 HEAD。续读优先原样使用返回的 next_call，保留 expected_checkpoint_id/expected_branch_id；snapshot_changed 时重新 resume_world，不能把新旧页拼接。不要编造 id。",
    inputSchema: { ...readExpectationShape, id: z.string().min(1), max_chars: z.number().int().min(1000).max(80_000).default(16_000).describe("单次读取正文上限。"), offset_chars: z.number().int().nonnegative().default(0).describe("从指定字符位置继续读取，使用上次返回的 next_offset。") },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ id, max_chars, offset_chars, expected_checkpoint_id, expected_branch_id, expected_read_version }) => {
    const library = await fetchWorldLibrary([{id, expected_read_version}]);
    if (!library) return {isError:true, content:jsonText({status:"not_found",id})};
    const result = await fetchSnapshotItem(library, { id, offset_chars, expected_checkpoint_id, expected_branch_id, expected_read_version }, baseUrl, max_chars);
    return result.status === "ok" ? { content: jsonText(result.item) } : { ...(result.status === "not_found" ? { isError: true } : {}), content: jsonText(result) };
  });

  server.registerTool("fetch_many", {
    title: "批量读取世界书记忆",
    description: "在同一存档快照读取最多 12 个 search 或续玩包给出的真实引用。返回 GM 内容，不能直接展示给玩家。单项不存在不影响其他项；续读携带 item.next_call 的存档点参数，snapshot_changed 时重新接档；deferred 项未读。",
    inputSchema: { requests: z.array(z.object({ ...readExpectationShape, id: z.string().min(1).max(500), offset_chars: z.number().int().nonnegative().default(0) })).min(1).max(12), max_chars_per_item: z.number().int().min(1000).max(16000).default(4000), total_chars: z.number().int().min(1000).max(48000).default(24000) },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ requests, max_chars_per_item, total_chars }) => {
    const library = await fetchWorldLibrary(requests);
    if (!library) return {content:jsonText({status:"world_required", results:[], message:"请使用同一个有效世界的引用。"})};
    const result = await fetchMany(library, requests, baseUrl, max_chars_per_item, total_chars);
    return { content: jsonText(result) };
  });

  server.registerTool("read_world_rules", {
    title: "读取完整必读规则提示词",
    description: "只读返回当前世界线全部规则的完整提示词；不按关键词、优先级或剧情预算删减。resume_world/prepare_turn 已自动返回 rule_prompt，完整时不重复调用。仅补读长规则或单独检查规则时使用；沿 next_call 同快照续读，全部拼接后才可生成回复。含 GM 暗档，不能直接展示给玩家；读取不写入、不推进剧情。",
    inputSchema: { ...readExpectationShape, world_id: z.string().min(1), player_action: z.string().max(4000).default(""), charter_version: z.string().optional(), offset_chars: z.number().int().nonnegative().default(0), max_chars: z.number().int().min(1000).max(RULE_PROMPT_PAGE_CHARS).default(RULE_PROMPT_PAGE_CHARS) },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, offset_chars, max_chars, player_action, charter_version, ...expected }) => {
    if (offset_chars > 0 && charter_version !== CHARTER_VERSION) {
      const result = {status:"requires_refresh", complete:false, next_call:{tool:"read_world_rules", arguments:{world_id, player_action}}};
      return {content:jsonText(result), structuredContent:result};
    }
    const library = await readLibrary(env.DB, world_id);
    if (offset_chars > 0 && (!expected.expected_checkpoint_id || !expected.expected_branch_id || !expected.expected_read_version)) {
      const result = { status: "requires_refresh", complete: false, message: "规则续读必须携带首段返回的存档点、分支和读取版本。", next_call: { tool: "read_world_rules", arguments: { world_id } } };
      return { isError: true, content: jsonText(result), structuredContent: result };
    }
    const checked = await checkReadSnapshot(library, world_id, expected);
    if (checked.status !== "ok") return { content: jsonText(checked), structuredContent: checked };
    const world = ensureWorldBranches(library.worlds.find((item) => item.id === world_id)!, library.sessions);
    const result = compileRulePrompt(world, checked.read_version, offset_chars, max_chars, player_action);
    if (offset_chars >= result.total_chars) return { isError: true, content: jsonText({ status: "invalid_offset", complete: false, message: "续读位置超出规则正文；原样使用 next_call。" }) };
    return { content: [{ type: "text", text: result.text }], structuredContent: { ...result, text: undefined, text_location: "content[0].text" } };
  });

  server.registerTool("get_world_changes", {
    title: "检查存档之后的变化",
    description: "只读比较当前 HEAD 与上次检查点，分页返回新增、更新和删除的记忆引用及变化分区。需要真实 branch_id 与 since_checkpoint_id；原样沿用 next_call 翻页，读取版本变化时拒绝拼接旧页。切线、回退或过期时返回 requires_refresh。仅比较检查点，不能替代新行动的 prepare_turn。结果含 GM 信息。",
    inputSchema: { ...readExpectationShape, world_id: z.string().min(1), branch_id: z.string().min(1), since_checkpoint_id: z.string().min(1), offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(100).default(50) },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, branch_id, since_checkpoint_id, offset, limit, expected_checkpoint_id, expected_branch_id, expected_read_version }) => {
    const library = await worldLookup(env.DB, world_id, {points:[since_checkpoint_id]});
    const checked = await checkReadSnapshot(library, world_id, {expected_checkpoint_id,expected_branch_id,expected_read_version});
    if (checked.status !== "ok") return {content:jsonText(checked),structuredContent:checked};
    const changes = inspectWorldChanges(library, world_id, branch_id, since_checkpoint_id, offset, limit);
    const next_call = typeof changes.next_offset === "number" ? {tool:"get_world_changes",arguments:{world_id,branch_id,since_checkpoint_id,offset:changes.next_offset,limit,expected_checkpoint_id:checked.checkpoint_id,expected_branch_id:checked.branch_id,expected_read_version:checked.read_version}} : changes.requires_refresh ? {tool:"resume_world",arguments:{world_id}} : null;
    const result = {...changes,source_read_version:checked.read_version,next_call};
    return { content: jsonText(result) };
  });

  server.registerTool("create_world", {
    title: "创建 RPG 世界",
    description: "当用户明确要求建立一个新 RPG 世界时创建独立世界档案。不要用它覆盖已有世界。",
    inputSchema: {
      name: z.string().min(1).max(100),
      genre: z.string().max(160).default("自定义 RPG 世界"),
      premise: z.string().max(3000).default("等待第一段剧情补全世界前提。"),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ name, genre, premise }) => {
    const {world, revision} = await createStoredWorld(env.DB, name, genre, premise);
    return {
      content: jsonText({ message: `已创建世界“${world.name}”，开局先调用 resume_world 读取世界规则。`, world_id: world.id, revision }),
      structuredContent: { world_id: world.id, name: world.name, revision, next_call: {tool:"resume_world", arguments:{world_id:world.id}} },
    };
  });

  server.registerTool("inspect_commit_status", {
    title: "核对审核卡存档结果",
    description: "当审核卡超时、刷新后不确定是否存上或重试前，按原始 mutation_id（幕后用 advance_id）只读核对。committed_current 表示此标识在当前分支；recorded_elsewhere 表示曾写入但现已回退或在另一线；not_found 不证明失败，不要生成新标识重复提交。",
    inputSchema: { world_id: z.string().min(1), mutation_id: z.string().min(8).max(160), kind: z.enum(["story", "advance"]).default("story") },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, mutation_id, kind }) => {
    const result = inspectCommitStatus(await readLibrary(env.DB, world_id, true), world_id, mutation_id, kind);
    return { content: jsonText(result), structuredContent: result };
  });

  server.registerTool("stage_story_turn", {
    title: "暂存有效剧情原文（非正史）",
    description: "智能模式中每个有新内容的剧情回合结束后暂存原文，尚未正式存档；turn_id首次生成后固定重试。原文含玩家选择与GM结果；m后生成的新剧情照常暂存，仅跳过闲聊、括号讨论、m本身及无变化。同一事件沿用event_id；仅明确事件结果或关键变化附boundary及原文证据（中途变化用event_status=ongoing）。回合数/篇幅不触发归档；先缓冲再归档，不重复申请既有授权。手动模式或do_not_save不写缓冲。",
    inputSchema: { world_id: z.string().min(1), turn_id: z.string().min(8).max(160), raw_text: z.string().min(1).max(80000),
      expected_checkpoint_id: z.string().min(1), expected_branch_id: z.string().min(1), expected_read_version: z.string().min(1).max(100),
      record_kind: z.enum(["story", "discussion", "no_change"]).default("story"), do_not_save: z.boolean().default(false),
      boundary: saveIntentShape.boundary,
      event_id: z.string().min(1).max(160).optional().describe("同一事件持续沿用；未完成也可登记，只有boundary的明确事实变化触发归档。"),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (args) => {
    const result = (value: Record<string, unknown>) => ({ content: jsonText(value), structuredContent: value });
    if (args.do_not_save || args.record_kind !== "story" || /^(?:m|继续|嗯|好)[！!。\s]*$/i.test(args.raw_text.trim())) return result({ status: "buffer_skipped", source_saved: false, written: false });
    const library = await readLibrary(env.DB, args.world_id), world = library.worlds.find((item) => item.id === args.world_id);
    if (!world) return result({ status: "world_missing", source_saved: false, written: false });
    const digest = await sha256Hex(JSON.stringify({ world_id: args.world_id, raw_text: args.raw_text, boundary: args.boundary, ...(args.event_id ? { event_id: args.event_id } : {}) }));
    const previousTurn = await readAutosaveTurn(env.DB, args.turn_id);
    if (previousTurn && (previousTurn.world_id !== args.world_id || previousTurn.digest !== digest)) return result({ status: "turn_id_conflict", source_saved: false, written: false });
    if (!previousTurn && effectiveSavePolicy(world).mode !== "smart") return result({ status: "buffer_skipped", reason: "manual_mode", source_saved: false, written: false });
    const checked = await checkReadSnapshot(library, args.world_id, args);
    if (!previousTurn && checked.status !== "ok") return result({ ...checked, source_saved: false, written: false });
    if (!previousTurn && args.boundary && !args.raw_text.normalize("NFKC").replace(/\s+/g, "").includes(args.boundary.outcome.normalize("NFKC").replace(/\s+/g, ""))) return result({ status: "boundary_source_mismatch", source_saved: false, written: false });
    if (checked.status !== "ok" && !previousTurn) return result(checked);
    const active = checked.status === "ok" ? await activeAutosaveBuffer(env.DB, args.world_id, checked.branch_id) : null;
    if (!previousTurn && active?.status === "submitting" && active.submission_digest) {
      const receipt = library.sessions.find((session) => session.id === `session-${active.mutation_id}` && session.worldId === args.world_id && session.automaticRequestDigest === active.submission_digest);
      if (receipt) await closeAutosaveBuffer(env.DB, active.id, active.submission_digest);
    }
    const staged = previousTurn ? { status: "already_buffered", source_saved: true, buffer: await readAutosaveBuffer(env.DB, previousTurn.buffer_id) }
      : await appendAutosaveTurn(env.DB, { world_id: args.world_id, branch_id: args.expected_branch_id, checkpoint_id: args.expected_checkpoint_id, read_version: args.expected_read_version,
        turn_id: args.turn_id, raw_text: args.raw_text, digest, boundary: args.boundary, event_id: args.event_id });
    const buffer = "buffer" in staged ? staged.buffer : null;
    const canonical = buffer ? inspectCommitStatus(library, args.world_id, buffer.mutation_id, "story") : null;
    const matchedReceipt = !!buffer?.submission_digest && library.sessions.some((session) => session.id === `session-${buffer.mutation_id}` && session.worldId === args.world_id && session.automaticRequestDigest === buffer.submission_digest);
    return result({ status: canonical?.status === "committed_current" || canonical?.status === "recorded_elsewhere" ? matchedReceipt ? canonical.status === "committed_current" ? "already_saved" : "recorded_elsewhere" : "id_conflict" : buffer?.status === "excluded" ? "buffer_excluded" : staged.status,
      source_saved: buffer?.status === "excluded" ? false : staged.source_saved, written: false, canon_saved: matchedReceipt && canonical?.status === "committed_current", ...(matchedReceipt && canonical?.status === "committed_current" ? { verified: true } : {}),
      ...(buffer ? { ...bufferReceipt(buffer), next_call: (staged.source_saved || staged.status === "buffer_full") && buffer.status === "collecting" && bufferDue(buffer)
        ? { tool: "prepare_autosave", arguments: { world_id: args.world_id, buffer_id: buffer.id } }
        : buffer.status === "submitting" ? { tool: "inspect_commit_status", arguments: { world_id: args.world_id, mutation_id: buffer.mutation_id, kind: "story" } } : null } : {}),
      message: buffer?.status === "excluded" ? "该批已按用户要求取消，不自动重放。" : staged.source_saved && buffer?.status === "collecting" ? "原文已缓冲，未入正史；仅事件结果按next_call整理正式存档，成功无需逐回合播报。" : "依据实际状态继续；buffer_full表示容量已满且本段未保存，需整理已发生事实或明确请求保存，不能把容量当事件完成。未缓冲原文保留并用原turn_id重试。" });
  });

  server.registerTool("prepare_autosave", {
    title: "读取待存批次并准备恢复",
    description: "只读原文缓冲，不写正史。事件结果、换窗口或超时恢复时调用。should_flush=false只恢复草稿，按next_call补读后继续；true才核对HEAD并整理save_template的新事实与continuation后save_story_update。缓冲不代表已发生的权威状态，旧基线需对照HEAD去重与核对冲突。submitting先inspect_commit_status，仅原参数重试，不重新抽取或换编号。",
    inputSchema: { world_id: z.string().min(1), buffer_id: z.string().min(1).optional(), reason: z.enum(["event", "cadence", "window_handoff"]).default("event") },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, buffer_id, reason }) => {
    const library = await readLibrary(env.DB, world_id), checked = await checkReadSnapshot(library, world_id, {});
    if (checked.status !== "ok") return { content: jsonText(checked), structuredContent: checked };
    const buffer = buffer_id ? await readAutosaveBuffer(env.DB, buffer_id) : await activeAutosaveBuffer(env.DB, world_id, checked.branch_id);
    if (!buffer || buffer.world_id !== world_id) return { content: jsonText({ status: "buffer_missing", written: false }) };
    const canonical = inspectCommitStatus(library, world_id, buffer.mutation_id, "story");
    const base = { authoritative: false, ...bufferReceipt(buffer), written: false, source_branch_id: buffer.branch_id };
    let result: Record<string, unknown>;
    if (canonical.status === "committed_current" || canonical.status === "recorded_elsewhere") {
      const matched = !!buffer.submission_digest && library.sessions.some((session) => session.id === `session-${buffer.mutation_id}` && session.worldId === world_id && session.automaticRequestDigest === buffer.submission_digest);
      result = matched ? { ...base, ...canonical, canon_saved: canonical.status === "committed_current", verified: canonical.status === "committed_current" }
        : { ...base, status: "id_conflict", canon_saved: false, message: "编号已有另一份提交，未把缓冲冒充已归档；保留原文核对，不换编号盲写。" };
    }
    else if (buffer.branch_id !== checked.branch_id) result = { ...base, status: "branch_mismatch", message: "缓冲属于其他分支；未切线，不自动重放。" };
    else if (buffer.status === "excluded") result = { ...base, status: "buffer_excluded", should_flush: false, message: "该批已取消，原文已清除，不自动重放。" };
    else if (buffer.status === "submitting") result = { ...base, status: "commit_status_required", next_call: { tool: "inspect_commit_status", arguments: { world_id, mutation_id: buffer.mutation_id, kind: "story" } },
      retry_call: buffer.submission_payload ? { tool: "save_story_update", arguments: JSON.parse(buffer.submission_payload) } : null, instruction: "先核对原提交；未知或not_found只允许原参数重试，不再抽取、不换编号。" };
    else {
      const source = await autosaveSource(env.DB, buffer.id);
      const afterRead = await readAutosaveBuffer(env.DB, buffer.id);
      if (buffer.status === "collecting" && (afterRead?.version !== buffer.version || afterRead?.status !== buffer.status)) {
        const changed = { ...base, status: "autosave_buffer_changed", next_call: { tool: "prepare_autosave", arguments: { world_id, buffer_id: buffer.id, reason } } };
        return { content: jsonText(changed), structuredContent: changed };
      }
      const mode = effectiveSavePolicy(library.worlds.find((world) => world.id === world_id)!).mode;
      result = buffer.status === "no_changes" ? { ...base, status: "no_changes", raw_text: source.raw_text, message: "本批已检查无新事实，未新增正史；保留非权威原文，不再次重放。" }
        : { ...base, status: bufferDue(buffer) ? "ready_to_extract" : "draft_restored", should_flush: bufferDue(buffer), auto_allowed: mode === "smart",
          requires_reconciliation: buffer.base_checkpoint_id !== checked.checkpoint_id || buffer.base_read_version !== checked.read_version,
          turn_ids: source.turn_ids, events: source.events,
          ...(!bufferDue(buffer) ? { next_call: { tool: "prepare_turn", arguments: { world_id } } } : {}), extraction_contract: { required: ["session_title", "changes"], continuation: "保留事件进行中与待选项；邀请不等于接受，计划不等于发生；仅相关待选项确已解决才更新或清空", source: "完整保留save_template.raw_text；changes仅含相对HEAD的新事实" }, save_template: { world_id, mutation_id: buffer.mutation_id, raw_text: source.raw_text, save_trigger: "buffer",
            autosave: { buffer_id: buffer.id, version: buffer.version, reason }, expected_checkpoint_id: checked.checkpoint_id, expected_branch_id: checked.branch_id, expected_read_version: checked.read_version },
          instruction: "should_flush=false时只恢复草稿，不因换窗口提交；有事件结果才按extraction_contract补齐模板提交；不省略失败事实，不升级声称/推测。遵守auto_allowed与should_flush；成功沿next_call接档。" };
    }
    return { content: [{ type: "text", text: `待存批次：${result.status}。原文与操作参数仅供GM，见structuredContent；这不是新的正史。` }], structuredContent: result };
  });

  server.registerTool("resume_world", {
    title: "自动接续 RPG 存档",
    description: RESUME_DESCRIPTION,
    inputSchema: { continuity: continuitySchema, prompt_format:z.enum(["assembled","legacy"]).default("assembled").describe("默认返回单份组装提示词 text；legacy 供旧客户端读取独立 rule_prompt.text 与剧情 text。"), query: z.string().max(240).default(""), world_id: z.string().min(1).optional(), player_action: z.string().max(4000).default(""), scene_continuity:sceneContinuitySchema, include_player_preview: z.boolean().default(false) },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ continuity, prompt_format, query, world_id, player_action, include_player_preview, scene_continuity }) => {
    const {library, resolution} = await resolveResumeLibrary(env.DB, query, world_id);
    if (!library || resolution.status !== "matched") return { content: jsonText(resolution), structuredContent: resolution };
    const readVersion = await worldReadVersion(library, resolution.world.world_id);
    const pack = prepareAutomaticContext(library, resolution.world.world_id, player_action, 16000, baseUrl, readVersion, scene_continuity);
    const { [ENTRY_RENDER_BLOCKS]: renderBlocks, [ENTRY_FACT_READS]: factReads, player_text, fact_selection, condition_checks, context_manifest: { selection, ...manifest }, ...gmPack } = pack;
    void renderBlocks;
    void factReads;
    void condition_checks;
    void fact_selection;
    void selection;
    const pendingAutosave = await autosaveOverview(env.DB,library,resolution.world.world_id,pack.branch_id,true);
    const gate = autosaveReadGate(pendingAutosave,pack.branch_id,pack.save_workflow.policy.mode === "smart" && pack.read_workflow.status !== "blocked",pack.automatic_read);
    const continuityInfo = await continuityForRead(env.DB, library, resolution.world.world_id, pack.save_workflow.policy.mode, gate, !!pack.consistency_warnings.length || (pack.read_workflow.status === "blocked"), pack.automatic_read, continuity);
    const payload = { status: pack.automatic_read.ready_for_play ? "ready" : "needs_context", world: resolution.world, ...gmPack, ...gate, ...continuityInfo, pending_autosave: pendingAutosave, context_manifest: manifest, ...(include_player_preview ? { player_text } : {}) };
    const output = prompt_format === "legacy" ? payload : assembleGenerationPrompt(payload);
    return {content:jsonText({message:prompt_format==="legacy"?`旧版续玩包已准备；${pack.session_bootstrap.instruction} 先读完整规则，再按HEAD续写。`:"读取 structuredContent.text 的本轮组装提示词；generation_prompt 标明生成状态与补读入口。",written:false}),structuredContent:output};
  });

  server.registerTool("prepare_turn", {
    title: "准备本轮必读记忆",
    description: "默认完整读取text中的本轮组装提示词（规则、接续状态、HEAD与记忆）。按generation_prompt.status先处理补读/恢复/冲突，rule_prompt正文已在text，不重复读取；长规则沿其next_call补齐，不按剧情预算截短。规则写入用save_world_rules。新窗口已知world_id或继续本轮时读取权威HEAD、持久保存模式和本窗口执行规则。未知世界先resume_world；用户要求切换模式用set_world_save_policy。GM记忆包默认在同一快照自动补读关键规则、暗档及遗漏的相关计划，长卡在有剩余空间时自动连续翻页。text 含暗档且不得直接揭示，需要玩家预览时设 include_player_preview=true。只需继续处理 context_manifest.read_before_play 中剩余的补读，自动读过的正文已在 text 内；截短规则不能当作完整规则。检索条目只能补背景，不能覆盖 HEAD；默认已在 character_knowledge 自动核对主角与相关角色的秘密知情范围；NPC 只能使用已登记秘密，claim 不等于事实，遗漏项按补读提示处理。",
    inputSchema: { continuity: continuitySchema, prompt_format:z.enum(["assembled","legacy"]).default("assembled").describe("默认返回单份组装提示词 text；legacy 供旧客户端读取独立 rule_prompt.text 与剧情 text。"), world_id: z.string().min(1), scene_continuity:sceneContinuitySchema, player_action: z.string().max(4000).default(""), auto_read: z.boolean().default(true).describe("默认自动补读关键依赖；仅诊断时关闭。"), include_player_preview: z.boolean().default(false).describe("需要玩家可见预览时启用；默认只返回 GM 包以减少重复正文。"), budget_tokens: z.number().int().min(6000).max(24000).default(16000).describe("记忆包预算，默认 16000 token；很长的场景可按需提高至 24000。") },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ continuity, prompt_format, world_id, player_action, budget_tokens, include_player_preview, auto_read, scene_continuity }) => {
    const library = await readLibrary(env.DB, world_id);
    const readVersion = await worldReadVersion(library, world_id);
    const pack = auto_read ? prepareAutomaticContext(library, world_id, player_action, budget_tokens, baseUrl, readVersion, scene_continuity) : compileTurnPack(library, world_id, player_action, budget_tokens, readVersion, scene_continuity);
    const { [ENTRY_RENDER_BLOCKS]: renderBlocks, [ENTRY_FACT_READS]: factReads, player_text, fact_selection, condition_checks, context_manifest, ...gmPack } = pack;
    void renderBlocks;
    void factReads;
    void condition_checks;
    void fact_selection;
    const { selection, ...manifest } = context_manifest;
    void selection;
    const pendingAutosave = await autosaveOverview(env.DB,library,world_id,pack.branch_id);
    const gate = autosaveReadGate(pendingAutosave,pack.branch_id,auto_read && pack.save_workflow.policy.mode === "smart" && (!("read_workflow" in pack) || pack.read_workflow.status !== "blocked"),"automatic_read" in pack ? pack.automatic_read : undefined);
    const continuityInfo = await continuityForRead(env.DB, library, world_id, pack.save_workflow.policy.mode, gate, !!pack.consistency_warnings.length || ("read_workflow" in pack && pack.read_workflow.status === "blocked"), "automatic_read" in pack ? pack.automatic_read : undefined, continuity);
    const payload = { ...gmPack, ...gate, ...continuityInfo, pending_autosave: pendingAutosave, context_manifest: manifest, ...(include_player_preview ? { player_text } : {}) };
    const output = prompt_format === "legacy" ? payload : assembleGenerationPrompt(payload);
    return {content:jsonText({message:prompt_format==="legacy"?`旧版续玩包已准备；${pack.session_bootstrap.instruction} 先读完整规则，再按HEAD续写。`:"读取 structuredContent.text 的本轮组装提示词；generation_prompt 标明生成状态与补读入口。",written:false}),structuredContent:output};
  });

  server.registerTool("inspect_turn_context", {
    title: "检查续玩包选取理由",
    description: "只读检查当前 HEAD 下的入包内容、摘录、预算遗漏及补读要求，不返回剧情正文，也不修改存档。原样使用 next_call 翻页，存档或世界资料变化时返回刷新指令，不混合新旧选取清单。需要实际续玩仍调用 prepare_turn。",
    inputSchema: { ...readExpectationShape, world_id: z.string().min(1), player_action: z.string().max(4000).default(""), budget_tokens: z.number().int().min(6000).max(24000).default(16000), offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(100).default(30) },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, player_action, budget_tokens, offset, limit, expected_checkpoint_id, expected_branch_id, expected_read_version }) => {
    const library = await readLibrary(env.DB, world_id);
    const checked = await checkReadSnapshot(library, world_id, {expected_checkpoint_id,expected_branch_id,expected_read_version});
    if (checked.status !== "ok") return {content:jsonText(checked),structuredContent:checked};
    const pack = compileTurnPack(library, world_id, player_action, budget_tokens, checked.read_version);
    const { selection, ...manifest } = pack.context_manifest;
    const next_offset = offset + limit < selection.length ? offset + limit : null;
    const next_call = next_offset === null ? null : {tool:"inspect_turn_context",arguments:{world_id,player_action,budget_tokens,offset:next_offset,limit,expected_checkpoint_id:checked.checkpoint_id,expected_branch_id:checked.branch_id,expected_read_version:checked.read_version}};
    const page = selection.slice(offset, offset + limit);
    const condition_checks = pack.condition_checks.filter((item) => page.some((selected) => selected.id === `entry:${world_id}:${item.entry_id}`));
    const fact_selection = pack.fact_selection.filter((item) => page.some((selected) => selected.id === `entry:${world_id}:${item.entry_id}`)).map((item) => ({ ...item, total_facts: item.facts.length, facts: item.facts.slice(0, 30), note: "最多展示前30条；完整事实及证据见实体正文与来源记录。" }));
    const audit = { world_id, source_read_version:checked.read_version, authoritative_head: pack.authoritative_head, head_checkpoint_id: pack.head_checkpoint_id, budget_tokens, estimated_tokens: pack.estimated_tokens, hard_pin_over_budget: pack.hard_pin_over_budget, consistency_warnings: pack.consistency_warnings, ...manifest, fact_selection, condition_checks, selection: page, total_items: selection.length, next_offset, next_call };
    return { content: [{ type: "text", text: `续玩包选取检查：${selection.length} 项候选；正文约 ${pack.estimated_tokens}/${budget_tokens} tokens。` }], structuredContent: audit };
  });

  server.registerTool("inspect_character_knowledge", {
    title: "核对角色知情范围",
    description: "写 NPC 对话前分页核对该角色确实知道的 GM 暗档。正文总量有限，截短时原样调用 next_call；续玩包补查会跳过同读取版本已完整读过的秘密。blocked_content 是无法展开的封存材料，不等于读完或角色不知情；未登记秘密不能仅凭 GM 知道就让 NPC 说出。",
    inputSchema: { ...readExpectationShape, world_id: z.string().min(1), character: z.string().min(1).max(160), offset_facts: z.number().int().nonnegative().default(0), offset_chars: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(40).default(12), max_chars: z.number().int().min(1000).max(16000).default(8000), exclude_fact_refs: z.array(z.object({entry_id:z.string().max(500),fact_id:z.string().max(500)})).max(100).default([]).describe("同一 expected_read_version 下已完整读取的事实引用，原样沿用续玩包参数。") },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, character, expected_checkpoint_id, expected_branch_id, expected_read_version, offset_facts, offset_chars, limit, max_chars, exclude_fact_refs }) => {
    const library = await readLibrary(env.DB, world_id);
    const checked = await checkReadSnapshot(library, world_id, { expected_checkpoint_id, expected_branch_id, expected_read_version });
    if (checked.status !== "ok") return { content: jsonText(checked), structuredContent: checked };
    if (exclude_fact_refs.length && !expected_read_version) {
      const result = { status:"requires_refresh", requires_refresh:true, message:"跳过已读事实需要原读取版本；请重新接档，不要跳过版本未知的秘密。", next_call:{tool:"resume_world",arguments:{world_id}} };
      return { content:jsonText(result), structuredContent:result };
    }
    const world = library.worlds.find((item) => item.id === world_id);
    if (!world) return { isError: true, content: jsonText({ error: "找不到目标世界" }) };
    const identity = characterIdentity(world, character);
    const facts = knownSecretsFor(world, character);
    const page = pageCharacterKnowledge(facts, { offset_facts, offset_chars, limit, max_chars, exclude_fact_refs });
    const { next_cursor, ...pageContent } = page.status === "ok" ? page : { ...page, next_cursor:null };
    const next_call = page.status !== "ok" ? {tool:"resume_world",arguments:{world_id}} : next_cursor ? { tool:"inspect_character_knowledge", arguments:{world_id,character,limit,max_chars,exclude_fact_refs,...next_cursor,expected_checkpoint_id:checked.checkpoint_id,expected_branch_id:checked.branch_id,expected_read_version:checked.read_version} } : null;
    const result = { world_id, character, source_read_version: checked.read_version, identity_status: identity.status, candidates: identity.candidates.map((entry) => ({ id: entry.id, title: entry.title })), ...pageContent, next_call, note: "重名时没有分配秘密，请用实体 ID 重查。只认当前世界的正式名称、已登记别名或 ID；知道 claim/inference/disputed 不代表其为真。分页结束不代表编码封存材料已读全；blocked_content 需核对可读来源。未列出的 GM 暗档不能推定此角色已知；普通公开记忆也须结合剧情判断。" };
    return { content: jsonText(result), structuredContent: result };
  });

  server.registerTool("set_world_protagonist", {
    title: "指定世界主角",
    description: "用户明确指出主角时，用实体 ID 固定主角人物卡；之后每轮续玩无条件包含主角及关键状态。",
    inputSchema: { world_id: z.string(), entity_ref: z.string() },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, entity_ref }) => {
    const outcome = await mutateStoredLibrary(env.DB, (library) => {
      const world = library.worlds.find((item) => item.id === world_id);
      if (!world) throw new Error("找不到目标世界");
      const protagonistId = normalizeEntityRef(world, entity_ref);
      if (world.entries.find((item) => item.id === protagonistId)?.type !== "角色") throw new Error("主角必须是角色实体");
      if (world.protagonistId === protagonistId) return { library, result: protagonistId };
      const next = updateWorkingCheckpoint({ ...ensureWorldBranches(world, library.sessions), protagonistId });
      return { library: { ...library, worlds: library.worlds.map((item) => item.id === world_id ? next : item) }, result: protagonistId };
    });
    return { content: jsonText({ protagonist_id: outcome.result, revision: outcome.stored.revision }), structuredContent: { protagonist_id: outcome.result } };
  });

  server.registerTool("rename_entity", {
    title: "正式更改实体名称",
    description: "改 canonical title，保留同一实体 ID 和历史别名；历史剧情原文不变。先 inspect_world_health 取得当前 checkpoint_id，再确认改名。",
    inputSchema: { world_id: z.string(), entity_ref: z.string(), new_canonical_title: z.string().min(1).max(160), expected_checkpoint_id: z.string(), mutation_id: z.string().min(8).max(160) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, entity_ref, new_canonical_title, expected_checkpoint_id, mutation_id }) => {
    const outcome = await mutateStoredLibrary(env.DB, (library, revision) => {
      const world = library.worlds.find((item) => item.id === world_id);
      if (!world) throw new Error("找不到目标世界");
      const prior = world.mutationLog?.find((item) => item.mutationId === mutation_id);
      if (prior) {
        const entityId = normalizeEntityRef(world, entity_ref);
        if (prior.kind !== "rename" || prior.changesApplied[0] !== entityId || world.entries.find((item) => item.id === entityId)?.title !== new_canonical_title.trim()) throw new Error("改名事务 ID 已被其他内容使用");
        return { library, result: { entity_id: entityId, checkpoint_id: prior.resultCheckpoint, already_committed: true } };
      }
      const next = renameWorldEntity(world, entity_ref, new_canonical_title, expected_checkpoint_id, mutation_id, revision);
      return { library: { ...library, worlds: library.worlds.map((item) => item.id === world_id ? next : item) }, result: { entity_id: normalizeEntityRef(next, entity_ref), checkpoint_id: activeCheckpoint(next)!.id, already_committed: false } };
    });
    return { content: jsonText({ ...outcome.result, canonical_title: new_canonical_title.trim(), revision: outcome.stored.revision }), structuredContent: outcome.result };
  });

  server.registerTool("list_world_agendas", {
    title: "读取幕后计划与时间",
    description: "GM 推进时间前读取 NPC / 势力的目标、资源、阻碍、六格行动进度和最近幕后结果；这些信息包含玩家未知的暗档。",
    inputSchema: { ...readExpectationShape, world_id: z.string().min(1), agenda_ids: z.array(z.string().min(1)).max(50).optional() },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, agenda_ids, expected_checkpoint_id, expected_branch_id, expected_read_version }) => {
    const library = await worldLookup(env.DB, world_id);
    const checked = await checkReadSnapshot(library, world_id, { expected_checkpoint_id, expected_branch_id, expected_read_version });
    if (checked.status !== "ok") return { content: jsonText(checked), structuredContent: checked };
    const world = library.worlds.find((item) => item.id === world_id);
    if (!world) return { isError: true, content: jsonText({ error: "找不到目标世界" }) };
    const ready = ensureWorldBranches(world, library.sessions);
    const result = { world_id, source_read_version: checked.read_version, branch_id: ready.activeBranchId, clock: ready.clock, agendas: (ready.agendas ?? []).filter(a => !agenda_ids || agenda_ids.includes(a.id)), offscreen_followup: offscreenFollowup(library, ready), recent_events: (ready.offscreenEvents ?? []).slice(-15), checkpoint_id: activeCheckpoint(ready)?.id };
    return { content: jsonText(result), structuredContent: result };
  });

  server.registerTool("create_world_agenda", {
    title: "设定 NPC 或势力的幕后目标",
    description: "用户明确要求让 NPC / 势力持续自主行动时，建立六格幕后计划；资源和阻碍都要有依据。此操作不推进时间，也不自动宣布成功。",
    inputSchema: {
      world_id: z.string().min(1), actor: z.string().min(1).max(160), actor_id: z.string().min(1).optional(),
      objective: z.string().min(1).max(500), resources: z.array(z.string().min(1).max(240)).max(15).default([]),
      obstacles: z.array(z.string().min(1).max(240)).max(15).default([]),
      visibility: z.enum(["public", "gm_only"]).default("gm_only"),
      known_by: z.array(z.string().min(1).max(160)).max(20).default([]),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ world_id, actor, actor_id, objective, resources, obstacles, visibility, known_by }) => {
    const outcome = await mutateStoredLibrary(env.DB, (library) => {
      const index = library.worlds.findIndex((item) => item.id === world_id);
      if (index < 0) throw new Error("找不到目标世界");
      if ((library.worlds[index].agendas ?? []).filter((item) => item.status === "active").length >= 50) throw new Error("这个世界已有过多进行中的幕后计划，请先结算部分目标");
      const next = createOffscreenAgenda(ensureWorldBranches(library.worlds[index],library.sessions), { actor, actorId: actor_id, objective, resources, obstacles, visibility, knownBy: known_by });
      return { library: next === library.worlds[index] ? library : { ...library, worlds: library.worlds.map((item) => item.id === world_id ? next : item) }, result: next.agendas!.find((item) => item.status === "active" && item.actor === actor.trim() && item.objective === objective.trim())! };
    });
    return { content: jsonText({ agenda_id: outcome.result.id, actor, objective, revision: outcome.stored.revision }), structuredContent: { agenda_id: outcome.result.id, revision: outcome.stored.revision } };
  });

  registerAppTool(server, "prepare_world_advance", {
    title: "审核幕后世界推进",
    description: "只读生成幕后审核卡。offscreen_followup触发时按需list_world_agendas，核对NPC知情/资源/阻碍，带source_session_id且ticks=0响应已保存事件，不再推进时间。同来源同计划只处理一次；结果须用户确认。单独推进时间须ticks>=1。",
    inputSchema: { advance_id: z.string().min(8).max(160).optional(), ...advanceBaseShape },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: ADVANCE_WIDGET_URI, visibility: ["model", "app"] } },
  }, async (args) => {
    const stored = await getStoredLibrary(env.DB);
    const library = stored?.library ?? cloneDefaultLibrary();
    const source = library.worlds.find((item) => item.id === args.world_id);
    if (!source) return { isError: true, content: jsonText({ error: "找不到目标世界" }) };
    const world = ensureWorldBranches(source, library.sessions);
    if (world.clock?.tick && world.clock.unit !== args.unit) return { isError: true, content: jsonText({ error: "当前世界已有时间单位，请沿用该单位" }) };
    const ids = new Set<string>();
    for (const outcome of args.outcomes) {
      if (ids.has(outcome.agenda_id) || !(world.agendas ?? []).some((item) => item.id === outcome.agenda_id && item.status === "active")) {
        return { isError: true, content: jsonText({ error: "幕后目标重复、已结束或不存在；请重新读取计划" }) };
      }
      ids.add(outcome.agenda_id);
    }
    try { validateEventAdvance(library, world, args); } catch (error) { return { isError: true, content: jsonText({ error: (error as Error).message }) }; }
    const advanceId = args.advance_id ?? crypto.randomUUID();
    const payload: WorldAdvance = {
      advance_id: advanceId, world_id: world.id, branch_id: world.activeBranchId,
      expected_revision: stored?.revision ?? 0, base_checkpoint_id: activeCheckpoint(world)!.id,
      ticks: args.ticks, unit: args.unit, label: args.label, outcomes: args.outcomes,
      ...(args.source_session_id ? { source_session_id: args.source_session_id } : {}),
    };
    const review = {
      ...payload, world_name: world.name, clock_before: world.clock ?? { tick: 0, unit: args.unit, label: "开局" },
      agendas: args.outcomes.map((outcome) => world.agendas!.find((item) => item.id === outcome.agenda_id)),
      warnings: args.outcomes.filter((item) => item.outcome === "completed" || item.outcome === "failed").map((item) => `${world.agendas!.find((agenda) => agenda.id === item.agenda_id)?.actor}的目标将结束；请核对结局依据。`),
    };
    return { content: [{ type: "text", text: `已提出 ${args.outcomes.length} 项幕后变化，等待你在卡片中确认。` }], structuredContent: { review, commit_payload: payload } };
  });

  server.registerTool("commit_world_advance", {
    title: "确认幕后时间推进",
    description: "仅供用户确认后的幕后审核卡提交，时间与结果在当前世界线生成存档点。",
    inputSchema: {
      advance_id: z.string().min(8).max(160), expected_revision: z.number().int().nonnegative(),
      base_checkpoint_id: z.string().min(1), branch_id: z.string().min(1), ...advanceBaseShape,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
  }, async (args) => {
    const update: WorldAdvance = args;
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(update)));
    const digest = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const outcome = await mutateStoredLibrary(env.DB, (library, revision) => {
      const applied = applyOffscreenAdvance(library, update, digest, revision);
      return { library: applied.library, result: applied };
    });
    const check = outcome.stored;
    const recorded = check?.library.worlds.find((item) => item.id === update.world_id)?.offscreenEvents?.find((item) => item.advanceId === update.advance_id && item.digest === digest);
    if (!recorded) throw new Error("幕后推进读回校验失败，请先检查当前存档再重试同一张卡");
    const currentWorld = check!.library.worlds.find((item) => item.id === update.world_id)!;
    const head = activeCheckpoint(currentWorld)!;
    const result = { handoff: { audience: "gm", world_id: currentWorld.id, branch_id: currentWorld.activeBranchId,
      current_checkpoint_id: head.id, current_revision: check!.revision, current_scene: head.currentScene, clock: head.clock,
      applied_agenda_ids: outcome.result.events.map((event) => event.agendaId),
      next_call: { tool: "resume_world", arguments: { world_id: currentWorld.id } }, instruction: "已验证幕后写入；刷新当前 HEAD，不能把秘密结果直接透露给玩家。" },
      verified: true, already_committed: outcome.result.alreadyCommitted, revision: check?.revision,
      clock: outcome.result.clock, event_count: outcome.result.events.length };
    return { content: jsonText(result), structuredContent: result };
  });

  server.registerTool("validate_turn", {
    title: "检查候选回复",
    description: "候选回复生成后只读检查结构化状态、知情泄露及当前适用规则的字面约束；带原续玩快照。返回违规项和待语义复核规则ID，不回传正文或整套规则。按已读rule_prompt自检语义后再展示回复，字面通过不保证整体合规。event只填真实节点类型；闲聊无需逐次调用。",
    inputSchema: {
      ...readExpectationShape,
      world_id: z.string().min(1), proposed_text: z.string().min(1).max(120_000),
      player_action: z.string().max(4000).default(""), event: z.string().max(80).default("general"),
      state_changes: z.array(stateChangeSchema).max(100).default([]),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, proposed_text, state_changes, player_action, event, ...expected }) => {
    const library = await readLibrary(env.DB, world_id);
    const checked = await checkReadSnapshot(library, world_id, expected);
    if (checked.status !== "ok") return { content: jsonText(checked), structuredContent: checked };
    const world = ensureWorldBranches(library.worlds.find((item) => item.id === world_id)!, library.sessions);
    const warnings = [...validateStateChanges(world, state_changes), ...validateKnowledgeLeaks(world, proposed_text)];
    const checks = checkReply(world, proposed_text, player_action, event);
    const result = { ...checks, status: warnings.length ? "needs_revision" : checks.status, warnings, branch_id: checked.branch_id,
      source_read_version: checked.read_version, semantic_review_instruction: "按已读rule_prompt核对返回ID；修正后再回复。语义、自然语言改写与玩家选择权由模型复核。" };
    return { content: [{ type: "text", text: `检查：${result.status}；违规${result.findings.length}项，状态/知情提示${warnings.length}项。` }], structuredContent: result };
  });

  server.registerTool("recap_world", {
    title: "回顾最近剧情与变化",
    description: "按当前世界线存档点查看最近几轮的摘要、记忆变化、状态变化和原始剧情 session_id。引用原文时进一步 fetch 对应剧情。",
    inputSchema: { world_id: z.string().min(1), limit: z.number().int().min(1).max(20).default(6) },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, limit }) => {
    const result = buildChapterRecap(await worldLookup(env.DB, world_id, {parents:limit}), world_id, limit);
    return { content: jsonText(result), structuredContent: result };
  });

  server.registerTool("compare_world_branches", {
    title: "比较两条 RPG 世界线",
    description: "查看两线共有的最后一条原始剧情、之后各自的记录、角色记忆、状态及幕后计划差异。先 list_branches 获取 branch_id。",
    inputSchema: { world_id: z.string().min(1), left_branch_id: z.string().min(1), right_branch_id: z.string().min(1) },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, left_branch_id, right_branch_id }) => {
    const world = (await worldLookup(env.DB, world_id, {branchHeads:[left_branch_id,right_branch_id]})).worlds.find((item) => item.id === world_id);
    if (!world) return { isError: true, content: jsonText({ error: "找不到目标世界" }) };
    const result = compareWorldBranches(world, left_branch_id, right_branch_id);
    return { content: jsonText(result), structuredContent: result };
  });

  server.registerTool("inspect_world_mutations", {
    title: "核对写入事务日志",
    description: "查看最近的剧情和改名事务，包含前后版本、分支存档点和实际写入的实体与状态 ID。",
    inputSchema: { world_id: z.string(), limit: z.number().int().min(1).max(50).default(10) },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, limit }) => {
    const world = (await worldLookup(env.DB, world_id)).worlds.find((item) => item.id === world_id);
    if (!world) throw new Error("找不到目标世界");
    const result = { world_id, mutations: await getWorldMutationEvents(env.DB, world_id, limit) };
    return { content: jsonText(result), structuredContent: result };
  });

  server.registerTool("list_branches", {
    title: "列出世界线与存档点",
    description: "Use this when 用户询问当前世界的分支或想从某个存档点重开；返回可用于后续操作的真实 id。",
    inputSchema: { world_id: z.string().min(1) },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id }) => {
    const { active_branch_id, branches } = await listWorldBranches(env.DB, world_id);
    const result = {world_id, active_branch_id, branches};
    return { content: jsonText(result), structuredContent: result };
  });

  server.registerTool("create_branch", {
    title: "从存档点建立世界线",
    description: "Use this when 用户明确要求重开或另走一条世界线；可以从当前节点或 list_branches 返回的 checkpoint_id 分支。",
    inputSchema: { world_id: z.string().min(1), name: z.string().min(1).max(100), checkpoint_id: z.string().min(1).optional() },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ world_id, name, checkpoint_id }) => {
    const outcome = await changeWorldBranch(env.DB, world_id,
      world => checkpoint_id ?? activeCheckpoint(world)?.id,
      world => createStoryBranch(world, name, checkpoint_id));
    return { content: jsonText({ branch_id: outcome.result.activeBranchId, name, revision: outcome.stored.revision }), structuredContent: { branch_id: outcome.result.activeBranchId, name } };
  });

  server.registerTool("switch_branch", {
    title: "切换 RPG 世界线",
    description: "Use this when 用户明确要求切换到 list_branches 返回的已有世界线；恢复该线的记忆和当前状态。",
    inputSchema: { world_id: z.string().min(1), branch_id: z.string().min(1) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, branch_id }) => {
    const outcome = await changeWorldBranch(env.DB, world_id,
      world => world.branches?.find(branch => branch.id === branch_id)?.headId,
      world => switchStoryBranch(world, branch_id));
    return { content: jsonText({ active_branch_id: outcome.result.activeBranchId, revision: outcome.stored.revision }), structuredContent: { active_branch_id: outcome.result.activeBranchId } };
  });

  server.registerTool("rewind_branch", {
    title: "撤回上一轮剧情",
    description: "Use this when 用户明确要求撤回当前世界线的上一轮；恢复前一个存档点，其他分支不受影响。",
    inputSchema: { world_id: z.string().min(1) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ world_id }) => {
    const outcome = await changeWorldBranch(env.DB, world_id,
      world => activeCheckpoint(world)?.parentId, rewindStoryBranch);
    return { content: jsonText({ checkpoint_id: activeCheckpoint(outcome.result)?.id, revision: outcome.stored.revision }), structuredContent: { checkpoint_id: activeCheckpoint(outcome.result)?.id } };
  });

  server.registerTool("inspect_world_health", {
    title: "检查世界书健康与实体匹配",
    description: "只读检查重名、别名重叠、缺失证据、争议及孤立状态。可带入待写入实体，返回匹配候选；不自动修复。也返回当前写入的撤销标识。",
    inputSchema: { world_id: z.string(), title: z.string().optional(), type: z.enum(["角色", "地点", "势力", "物品", "规则", "事件", "任务", "其他"]).optional() },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, title, type }) => {
    const library = await readLibrary(env.DB, world_id);
    const source = library.worlds.find((item) => item.id === world_id);
    if (!source) throw new Error("找不到目标世界");
    const world = ensureWorldBranches(source, library.sessions);
    const head = activeCheckpoint(world)!;
    const candidates = title ? matchEntity(world, { action: "new", type: type ?? "角色", title, target_title: "", subtitle: "", facts: [], evidence: "", confidence: "low" }).candidates.map((entry) => ({ id: entry.id, title: entry.title, aliases: entry.aliases ?? [] })) : [];
    const snapshot = await checkReadSnapshot(library, world_id, {});
    const result = { ...checkWorldHealth(world), candidates, ...(snapshot.status === "ok" ? { expected_arguments: { world_id, expected_checkpoint_id: snapshot.checkpoint_id, expected_branch_id: snapshot.branch_id, expected_read_version: snapshot.read_version } } : {}), checkpoint_id: head.id, mutation_id: head.sessionId?.startsWith("session-") ? head.sessionId.slice(8) : null };
    return { content: jsonText(result), structuredContent: result };
  });

  server.registerTool("inspect_memory_maintenance", {
    title: "查看自动整理与归档来源",
    description: "只在需要核对自动整理结果时调用；按页返回归档摘要、保留原因、重复事实数量和完整原文引用。含 GM 元数据，不直接给玩家。自动整理随有效存档触发，无需每轮调用。",
    inputSchema: { ...readExpectationShape, world_id: z.string().min(1), offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(50).default(20) },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, offset, limit, ...expected }) => {
    const library = await worldLookup(env.DB, world_id);
    const checked = await checkReadSnapshot(library, world_id, expected);
    if (checked.status !== "ok") return { content: jsonText(checked), structuredContent: checked };
    const world = ensureWorldBranches(library.worlds.find((item) => item.id === world_id)!, library.sessions);
    const page = inspectMemoryMaintenance(world, activeCheckpoint(world)!, offset, limit);
    const guard = { expected_checkpoint_id: checked.checkpoint_id, expected_branch_id: checked.branch_id, expected_read_version: checked.read_version };
    const result = { ...page, ...guard, next_call: page.next_offset === null ? null : { tool: "inspect_memory_maintenance", arguments: { world_id, offset: page.next_offset, limit, ...guard } } };
    return { content: [{ type: "text" as const, text: `已核对 ${page.items.length} 项记忆；归档原文均保留。` }], structuredContent: result };
  });

  server.registerTool("restore_memory", {
    title: "恢复记忆并停止自动归档",
    description: "用户要求恢复某条归档记忆或长期保留时使用。保留原事实和来源，当前分支恢复正常读取，并标记不再自动归档；普通查询只需 fetch，不必恢复。携带整理清单或续玩包的读取版本。",
    inputSchema: { world_id: z.string().min(1), entry_id: z.string().min(1), expected_checkpoint_id: z.string().min(1), expected_branch_id: z.string().min(1), expected_read_version: z.string().min(1) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ world_id, entry_id, ...expected }) => {
    const stored = await getStoredLibrary(env.DB);
    const checked = await checkReadSnapshot(stored?.library ?? cloneDefaultLibrary(), world_id, expected);
    if (checked.status !== "ok") return { content: jsonText(checked), structuredContent: checked };
    const outcome = await mutateStoredLibrary(env.DB, (library, revision) => {
      if (revision !== (stored?.revision ?? 0)) throw new Error("记忆或存档已变化，请重新读取整理清单后恢复");
      const world = ensureWorldBranches(library.worlds.find((item) => item.id === world_id)!, library.sessions);
      const next = restoreMemory(world, normalizeEntityRef(world, entry_id));
      return { library: next === world ? library : { ...library, worlds: library.worlds.map((item) => item.id === world_id ? next : item) }, result: activeCheckpoint(next)!.id };
    });
    const result = { status: "restored", entry_id, checkpoint_id: outcome.result, revision: outcome.stored.revision, next_call: { tool: "resume_world", arguments: { world_id } } };
    return { content: jsonText(result), structuredContent: result };
  });

  server.registerTool("merge_world_entities", {
    title: "合并已确认的重复实体",
    description: "只有用户明确确认两个条目是同一实体后才能调用。保留目标 ID、双方正文和别名，更新结构化知情者/适用范围与状态主体引用；自然语言正文不会自动重写。存在状态冲突时拒绝。可通过撤回存档点恢复。",
    inputSchema: { world_id: z.string(), source_id: z.string(), target_id: z.string(), expected_checkpoint_id: z.string() },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, async ({ world_id, source_id, target_id, expected_checkpoint_id }) => {
    const outcome = await mutateStoredLibrary(env.DB, (library) => {
      const source = library.worlds.find((item) => item.id === world_id);
      if (!source) throw new Error("找不到目标世界");
      const next = mergeEntities(ensureWorldBranches(source, library.sessions), source_id, target_id, expected_checkpoint_id);
      return { library: { ...library, worlds: library.worlds.map((item) => item.id === world_id ? next : item) }, result: target_id };
    });
    return { content: jsonText({ target_id: outcome.result, revision: outcome.stored.revision, message: "已合并；历史存档仍保留原条目" }) };
  });

  server.registerTool("undo_story_update", {
    title: "撤销指定的最近一轮写入",
    description: "仅在用户明确要求撤销时使用。先 inspect_world_health 取得当前 checkpoint_id 和 mutation_id；只允许撤销对应的当前写入，拒绝跳过后续编辑。原始记录保留，可从历史存档点另建分支恢复。",
    inputSchema: { world_id: z.string(), mutation_id: z.string(), expected_checkpoint_id: z.string() },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, async ({ world_id, mutation_id, expected_checkpoint_id }) => {
    const outcome = await changeWorldBranch(env.DB, world_id,
      world => activeCheckpoint(world)?.parentId, world => undoMutation(world, mutation_id, expected_checkpoint_id));
    return { content: jsonText({ checkpoint_id: activeCheckpoint(outcome.result)!.id, revision: outcome.stored.revision, message: "已撤销指定写入，原始档案仍保留" }) };
  });

  // Keep the legacy preparation endpoint read-only. Cached callers must not
  // accidentally gain write authority; they get an explicit write handoff.
  server.registerTool("prepare_story_update", {
    title: "准备自动存档（旧入口兼容）",
    description: "常规剧情优先直接 save_story_update。本旧入口只读核对，不弹审核卡、不写入；ready_to_save 时按 next_call 继续自动保存，不等用户点击。携带续玩包快照参数以拒绝过期草稿；超时重用原参数与 mutation_id，先 inspect_commit_status。用户要求仅预览或手动审核时用 review_story_update，不能自动执行写入。",
    inputSchema: { ...storyDraftShape, ...readExpectationShape },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (args) => {
    const stored = await getStoredLibrary(env.DB, undefined, args.world_id, false, args.expected_read_version?.startsWith("rv2-") ?? false), library = stored?.library ?? cloneDefaultLibrary();
    const result = (value: Record<string, unknown>) => storySaveResult("prepare_story_update", { written: false, ...value });
    // A retry of an existing submission must never acquire fresh guards or a
    // new ID. Inspect its original receipt before deciding what to do next.
    if (args.mutation_id && library.sessions.some((session) => session.id === `session-${args.mutation_id}`)) return result({
      status: "commit_status_required", next_call: { tool: "inspect_commit_status", arguments: { world_id: args.world_id, mutation_id: args.mutation_id, kind: "story" } },
      message: "该编号已有记录。先核对原提交；不要用新的快照参数重放或换编号补写。",
    });
    const checked = await checkReadSnapshot(library, args.world_id, { ...args, expected_branch_id: args.expected_branch_id ?? args.branch_id });
    if (checked.status !== "ok") return result(checked);
    const mutation_id = args.mutation_id ?? `prepared-${await sha256Hex(JSON.stringify({ draft: args, checkpoint: checked.checkpoint_id, read_version: checked.read_version }))}`;
    const prepared = prepareStoryReview(library, stored?.revision ?? 0, { ...args, mutation_id });
    if (!prepared.structuredContent) return prepared;
    const world = ensureWorldBranches(library.worlds.find((item) => item.id === args.world_id)!, library.sessions);
    const automatic = automaticStoryReview(world, prepared.structuredContent.commit_payload);
    const reasons = [...automatic.reasons, ...prepared.structuredContent.review.payload_notes];
    if (reasons.length) return result({ status: "needs_review", success: false, mutation_id, reasons: reasons.slice(0, 12), diagnostics: automatic.diagnostics, message: "本批未写入。按 diagnostics 的 code/path 和 recovery 修正，向用户简短报告实际失败字段，勿编造跨月限制或重试次数锁；不能拿备份代替存档。不自动弹卡，用户要求手动审核才 review_story_update。" });
    if (automatic.no_changes) return result({ status: "no_changes", success: true, skipped_facts: automatic.skipped_facts, skipped_states: automatic.skipped_states });
    return result({ status: "ready_to_save", mutation_id, merged_changes: automatic.merged_changes,
      next_call: { tool: "save_story_update", arguments: { ...args, mutation_id, expected_checkpoint_id: checked.checkpoint_id, expected_branch_id: checked.branch_id, expected_read_version: checked.read_version } },
      message: "仅完成只读准备，尚未保存。常规存档请求下，核对原文与既有设定后立即执行 next_call，无需用户点卡。仅预览/手动审核请求不得自动写入；只在保存回执 verified=true 且 status=saved/already_saved 时说明已保存。",
    });
  });

  registerAppTool(server, "review_story_update", {
    title: "手动审核剧情变化",
    description: [
      "仅当用户明确要求手动审核、核对真实冲突或调整章节设计时展示审核卡。常规存档用 save_story_update；闲聊和无变化时不要调用。此步骤只读，先核对既有世界书。",
      "new 表示新实体，update 表示对既有实体追加事实，conflict 表示与旧设定明确冲突。",
      "冲突项默认不选；只写原文明确支持的原子事实，并给出短证据。",
      "分类信息可省略，由系统按安全默认值补全；玩家未知的事实设 visibility=gm_only 并填 known_by。审核卡展示字段即使误带入也会忽略。",
    ].join(" "),
    inputSchema: storyDraftShape,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: {
      ui: { resourceUri: REVIEW_WIDGET_URI, visibility: ["model", "app"] },



    },
  }, async (args) => {
    const stored = await getStoredLibrary(env.DB, undefined, args.world_id, false);
    return prepareStoryReview(stored?.library ?? cloneDefaultLibrary(), stored?.revision ?? 0, args);
  });

const automaticSaveSchema = z.object({...storyDraftShape, mutation_id:z.string().min(8).max(160), expected_checkpoint_id:z.string().min(1),expected_branch_id:z.string().min(1),expected_read_version:z.string().min(1).max(100)});
  const saveAutomatically = async (args:Omit<z.infer<typeof automaticSaveSchema>, "changes"> & { changes: RuleChangeInput[] }, rulesOnly = false) => {
    const stored = await getStoredLibrary(env.DB, undefined, args.world_id, false, args.expected_read_version?.startsWith("rv2-") ?? false), library = stored?.library ?? cloneDefaultLibrary();
    const inputDigest = await sha256Hex((rulesOnly ? "rules:" : "") + JSON.stringify(args));
    const previous = library.sessions.find((session) => session.id === `session-${args.mutation_id}`);
    const result = (value: Record<string, unknown>) => storySaveResult(rulesOnly ? "save_world_rules" : "save_story_update", { written: false, ...value });
    const buffer = args.autosave ? await readAutosaveBuffer(env.DB, args.autosave.buffer_id) : null;
    const finishBuffer = async (status: "committed" | "no_changes" = "committed") => {
      if (!buffer || buffer.world_id !== args.world_id || buffer.mutation_id !== args.mutation_id) return false;
      try { await closeAutosaveBuffer(env.DB, buffer.id, inputDigest, status); return false; } catch { return true; }
    };
    const requestedWorld = library.worlds.find((world) => world.id === args.world_id);
    if (requestedWorld && args.save_trigger === "do_not_save") {
      if (args.autosave) {
        if (!buffer || buffer.world_id !== args.world_id || buffer.branch_id !== args.expected_branch_id || buffer.mutation_id !== args.mutation_id || buffer.version !== args.autosave.version) return result({status:"autosave_buffer_changed",success:false,message:"未取消另一份或更新后的缓冲，请先核对目标批次。"});
        if (previous) return result({status:"commit_status_required",success:false,next_call:{tool:"inspect_commit_status",arguments:{world_id:args.world_id,mutation_id:args.mutation_id,kind:"story"}},message:"此编号已有正式记录；本次未新写，也没有撤销旧记录。"});
        if (buffer.status === "submitting") return result({status:"commit_status_required",success:false,next_call:{tool:"prepare_autosave",arguments:{world_id:args.world_id,buffer_id:buffer.id}},message:"原提交结果未知，不能宣称已取消；先核对原提交。"});
        if (await excludeAutosaveBuffer(env.DB,buffer.id,buffer.version)) return result({status:"buffer_excluded",success:true,written:false,source_cleared:true,message:"本批待存原文已按要求取消，不会在换窗口后自动补存。"});
        return result({status:"autosave_buffer_changed",success:false,message:"缓冲版本或提交状态已变化，本次没有取消。"});
      }
      return result(checkSaveIntent(requestedWorld,args));
    }
    if (requestedWorld && !previous && effectiveSavePolicy(requestedWorld).mode === "manual" && args.save_trigger && args.save_trigger !== "user_request") return result(checkSaveIntent(requestedWorld,args));
    if (previous) {
      if (previous.worldId !== args.world_id || previous.automaticRequestDigest !== inputDigest) return result({ status: "id_conflict", success: false, message: "相同提交编号已用于不同内容；没有再次写入。先核对原提交，不要自动换编号补写。" });
      const status = inspectCommitStatus(library, args.world_id, args.mutation_id, "story");
      const world = library.worlds.find((item) => item.id === args.world_id)!;
      const audit = world.mutationLog?.find((item) => item.kind === "story" && item.mutationId === args.mutation_id);
      if (status.status !== "committed_current" || !audit || world.activeBranchId !== args.expected_branch_id) return result({ ...status, success: false });
      const cleanupPending = await finishBuffer();
      return result({ ...(args.autosave ? { next_call: { tool: "resume_world", arguments: { world_id: args.world_id } } } : {}), status: "already_saved", success: true, verified: true, already_committed: true, ...(cleanupPending ? { cleanup_pending: true } : {}), change_count: previous.changeCount, handoff: storyHandoff(world, audit, stored?.revision ?? 0, previous.changeCount) });
    }
    if (args.autosave) {
      if (rulesOnly || !buffer || buffer.world_id !== args.world_id || buffer.branch_id !== args.expected_branch_id || buffer.mutation_id !== args.mutation_id || buffer.version !== args.autosave.version) return result({ status: "autosave_buffer_changed", success: false, next_call: { tool: "prepare_autosave", arguments: { world_id: args.world_id, buffer_id: args.autosave.buffer_id } } });
      if (buffer.status === "no_changes" && buffer.submission_digest === inputDigest) return result({ status: "no_changes", success: true, written: false });
      if (!["collecting", "submitting"].includes(buffer.status)) return result({ status: "buffer_closed", success: false, message: "批次已结束，不能再次重放。" });
      if (buffer.status === "submitting" && buffer.submission_digest !== inputDigest) return result({ status: "commit_status_required", success: false, next_call: { tool: "prepare_autosave", arguments: { world_id: args.world_id, buffer_id: buffer.id } }, message: "原提交结果未知，不能用另一份抽取覆盖；只核对并重试原参数。" });
      const bufferedSource = await autosaveSource(env.DB, buffer.id);
      const currentBuffer = await readAutosaveBuffer(env.DB, buffer.id);
      if (currentBuffer?.version !== buffer.version || currentBuffer?.status !== buffer.status) return result({ status: "autosave_buffer_changed", success: false, next_call: { tool: "prepare_autosave", arguments: { world_id: args.world_id, buffer_id: buffer.id } } });
      if (bufferedSource.raw_text !== args.raw_text) return result({ status: "buffer_source_mismatch", success: false, message: "提交原文必须与完整缓冲逐字一致，不能截掉失败事实或改写来源。" });
    }
    const checked = await checkReadSnapshot(library, args.world_id, args);
    if (checked.status !== "ok") {
      if (buffer?.status === "submitting" && buffer.submission_digest === inputDigest) await releaseAutosaveBuffer(env.DB, buffer.id, inputDigest);
      const draft = !rulesOnly && library.worlds.some(w=>w.id===args.world_id) && args.save_trigger!=="do_not_save" ? await stageDraft(env.DB,args.world_id,args.mutation_id,args,checked,inputDigest) : {};
      return result({ ...checked,...draft,success:false });
    }
    const target = library.worlds.find(item => item.id === args.world_id)!;
    if (rulesOnly && args.changes.some((change) => {
      const existing = change.target_id ? target.entries.find((entry) => entry.id === normalizeEntityRef(target, change.target_id!)) : matchEntity(target, writableChange(change)).target;
      return change.type !== "规则" || change.state_changes?.length || existing && existing.type !== "规则";
    })) {
      return result({ status: "invalid_rule_target", success: false, message: "规则写入只能新增或更新规则条目，不能修改人物、事件或状态。" });
    }
    if (!rulesOnly && args.changes.some((change) => change.rule_control)) return result({ status: "rule_write_required", success: false, message: "规则版本与临时范围仅通过save_world_rules维护。" });
    const intent = checkSaveIntent(target, buffer && args.save_trigger !== "user_request" && args.save_trigger !== "do_not_save" ? {...args, save_trigger: "buffer"} : args, !!buffer && (bufferDue(buffer) || buffer.status === "submitting"));
    if(intent.status !== "allowed") return result(intent);
    const prepared = prepareStoryReview(library, stored?.revision ?? 0, args);
    if (!prepared.structuredContent) return prepared;
    const world = ensureWorldBranches(library.worlds.find((item) => item.id === args.world_id)!, library.sessions);
    const automatic = automaticStoryReview(world, prepared.structuredContent.commit_payload);
    const reasons = [...automatic.reasons, ...prepared.structuredContent.review.payload_notes];
    if (reasons.length) {
      const draft = rulesOnly ? {} : await stageDraft(env.DB,args.world_id,args.mutation_id,args,{reasons,diagnostics:automatic.diagnostics},inputDigest);
      return result({ ...draft, status: "needs_review", success: false, mutation_id: args.mutation_id, reasons: reasons.slice(0, 12), diagnostics: automatic.diagnostics, message: rulesOnly ? "规则未写入。按 diagnostics 核对真实用户原文和规则目标，再以原 mutation_id 重试 save_world_rules；实际冲突或修正用 review_story_update 核对，不伪造证据。" : "本批未写入。按 diagnostics 的 code/path 和 recovery 修正，向用户简短报告实际失败字段，勿编造跨月限制或重试次数锁；不能拿备份代替存档。不自动弹卡。草稿不是正式存档；用 revise_story_draft 只补交出错字段，再 save_story_draft。" });
    }
    if (buffer && args.autosave) {
      if (new TextEncoder().encode(JSON.stringify(args)).length > 1500000) return result({ status: "submission_too_large", success: false, message: "整理参数过大；原文仍在缓冲，未写正史。" });
      if (!await freezeAutosaveBuffer(env.DB, buffer.id, args.autosave.version, inputDigest, args)) return result({ status: "autosave_buffer_changed", success: false, next_call: { tool: "prepare_autosave", arguments: { world_id: args.world_id, buffer_id: buffer.id } }, message: "缓冲已有新回合或原提交仍占用；先核对，不丢原文。" });
    }
    if (automatic.no_changes) {
      const cleanupPending = await finishBuffer("no_changes");
      return result({ status: "no_changes", success: true, written: false, ...(cleanupPending ? { cleanup_pending: true } : {}), skipped_facts: automatic.skipped_facts, skipped_states: automatic.skipped_states, message: "没有新的可写事实或上下文变化，已跳过；不新增剧情记录或存档点。" });
    }
    try {
      const storyEvents = buffer ? (await autosaveSource(env.DB, buffer.id)).events : args.boundary && args.raw_text.normalize("NFKC").replace(/\s+/g, "").includes(args.boundary.outcome.normalize("NFKC").replace(/\s+/g, "")) ? [{ event_id: args.mutation_id, source_turn_id: args.mutation_id, status: args.boundary.event_status ?? "resolved", kind: args.boundary.kind, evidence: args.boundary.outcome }] : [];
      const saved = await persistStoryUpdate(env, { ...prepared.structuredContent.commit_payload, ...(storyEvents.length ? { story_events: storyEvents } : {}), changes: automatic.changes }, undefined, inputDigest, rulesOnly ? "rules" : "story", stored);
      const { audit, ...receipt } = saved.structuredContent;
      void audit;
      let cleanupPending = await finishBuffer();
      if (!rulesOnly) { try { await finishDraft(env.DB,args.world_id,args.mutation_id,true); } catch { cleanupPending = true; } }
      return result({ ...receipt, status: "saved", written: true, ...(args.autosave ? { next_call: { tool: "resume_world", arguments: { world_id: args.world_id } } } : {}), ...(cleanupPending ? { cleanup_pending: true } : {}), ...(rulesOnly ? { record_kind: "rules", next_call: { tool: "resume_world", arguments: { world_id: args.world_id } }, message: "规则已独立写入并读回验证；场景、世界时间和未完线索保持原值。重新接档即可载入更新后的完整规则提示词。" } : {}), merged_changes: automatic.merged_changes, skipped_facts: automatic.skipped_facts, skipped_states: automatic.skipped_states });
    } catch (error) {
      if (error instanceof SessionIdConflict) return result({ status: "id_conflict", success: false, written: false, message: error.message });
      if (!(error instanceof AutomaticWriteRefresh)) throw error;
      return result({ status: "snapshot_changed", success: false, requires_refresh: true, next_call: { tool: "resume_world", arguments: { world_id: args.world_id } }, message: "自动检查期间出现新的云端版本，本批没有写入；重新接档核对原剧情后再整理。" });
    }
  };
  server.registerTool("save_world_rules", {
    title: "独立写入世界规则",
    description: "用户制定规则，或已授权的临时范围确实结束时使用。rule_control：replace替换正文，retire停用，duration登记临时边界，overrides明确覆盖ID。事实与证据摘录真实来源；未登记章节/时钟不猜边界，until_resolved核对已登记结束条件后retire，无需重复申请原授权。携带续玩快照，原mutation_id重试；不推进剧情或改变保存模式。读取用rule_prompt/read_world_rules。",
    inputSchema: {
      world_id: z.string().min(1), mutation_id: z.string().min(8).max(160),
      expected_checkpoint_id: z.string().min(1), expected_branch_id: z.string().min(1), expected_read_version: z.string().min(1).max(100),
      raw_text: z.string().min(1).max(240000).describe("用户制定或修改规则的真实原文。"),
      title: z.string().min(1).max(160).default("世界规则更新"),
      source_name: z.string().min(1).max(240).default("用户规则要求"),
      rules: z.array(modelChangeSchema.omit({ type: true, state_changes: true, memory_kind: true, certainty: true }).extend({ action: z.enum(["new", "update"]), rule_control: ruleControlSchema.optional().describe("replace完整替换当前正文；retire停用。overrides明确覆盖规则ID，临时规则过期后原规则恢复。duration默认长期；until_resolved必须注明范围/结束条件，结束时显式retire，不猜时间。") }).strict()).min(1).max(60),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ rules, title, ...args }) => saveAutomatically({ ...args, session_title: `[规则更新] ${title}`, session_summary: "独立维护规则；没有推进剧情。", save_trigger: "user_request", changes: rules.map((rule) => ({ ...rule, type: "规则" as const, memory_kind: "fixed" as const, certainty: "confirmed" as const })) }, true));
  server.registerTool("set_world_save_policy", {
    title: "开启或关闭自动存档（跨窗口记住）",
    description:SAVE_MODE_DESCRIPTION,
    inputSchema:{
      world_id:z.string().min(1).optional().describe("已接档时用返回的world_id；不知道ID可只填query。"),
      query:z.string().max(240).default("").describe("世界名称或已登记主角名，例如雾港纪事；多世界时不要猜测当前网页世界。"),
      mode:z.enum(["manual","smart"]).describe("smart=开自动存档，manual=只在用户要求时保存。"),
      expected_version:z.number().int().nonnegative().optional().describe("旧客户端兼容；可省略，由服务端读取并检查并发版本。"),
    },
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  }, async({world_id,query,mode,expected_version})=>{
    const before=await readLibrary(env.DB);
    const resolution=selectResumeWorld(before,query,world_id);
    if(resolution.status!=="matched") return {content:jsonText({...resolution,written:false}),structuredContent:{...resolution,written:false}};
    const targetId=resolution.world.world_id;
    const baseline=before.worlds.find(world=>world.id===targetId)!;
    const version=expected_version??baseline.savePolicy?.version??0;
    const outcome=await mutateStoredLibrary(env.DB,library=>{
      const world=library.worlds.find(item=>item.id===targetId); if(!world) throw new Error("找不到目标世界");
      const current=effectiveSavePolicy(world);
      if(world.savePolicy && current.mode===mode) return {library,result:{status:"save_policy_unchanged",changed:false,world_id:targetId,...current}};
      if(current.version!==version) return {library,result:{status:"save_policy_changed",changed:false,world_id:targetId,...current}};
      const next={...world,savePolicy:{mode,version:version+1,updatedAt:new Date().toISOString()}};
      return {library:{...library,worlds:library.worlds.map(item=>item.id===targetId?next:item)},result:{status:"save_policy_updated",changed:true,world_id:targetId,...effectiveSavePolicy(next)}};
    });
    const result={...outcome.result, success:outcome.result.status!=="save_policy_changed", written:false, settings_saved:outcome.result.status!=="save_policy_changed",
      next_call:{tool:"resume_world",arguments:{world_id:targetId}},
      message:outcome.result.status==="save_policy_changed"?"另一窗口已修改保存模式；未覆盖，请重新接档核对当前用户意图。":"保存模式已在云端记住，换窗口后接档会恢复。这里只更新偏好，尚未保存新剧情；按next_call取得新的读取版本。"};
    return {...(!result.success ? {isError:true} : {}),content:jsonText(result),structuredContent:result};
  });
  server.registerTool("inspect_story_drafts",{
    description:"GM读取未写入的云端草稿。默认仅短目录；提供draft_id才读取完整原文与诊断。草稿不能当权威剧情。",
    inputSchema:{world_id:z.string(),draft_id:z.string().optional()},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({world_id,draft_id})=>{
    const library=await readLibrary(env.DB, world_id); if(!library.worlds.some(w=>w.id===world_id)) throw new Error("找不到目标世界");
    if(!draft_id) return {content:jsonText({authoritative:false,drafts:await listDrafts(env.DB,world_id)})};
    const draft=await readDraft(env.DB,draft_id); if(!draft||draft.world_id!==world_id) throw new Error("找不到草稿");
    return {content:jsonText({...draft,payload:JSON.parse(draft.payload),diagnostics:JSON.parse(draft.diagnostics),authoritative:false})};
  });
  server.registerTool("revise_story_draft",{
    description:"只修改失败草稿的指定字段，不重传原文、不写正式剧情。不能改原文、世界、mutation_id或快照；快照过期必须接档核对，不能自动换HEAD。",
    inputSchema:{draft_id:z.string(),expected_version:z.number().int().positive(),patches:z.array(z.object({path:z.string().max(180),value:z.unknown()})).min(1).max(60)},
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  },async({draft_id,expected_version,patches})=>{
    const draft=await readDraft(env.DB,draft_id); if(!draft||draft.version!==expected_version||draft.status!=="pending") throw new Error("草稿版本已变化或正在提交，请重新检查草稿与原提交回执");
    const payload=automaticSaveSchema.parse(patchSaveDraft(JSON.parse(draft.payload),patches.map(p=>({path:p.path,value:p.value}))));
    if(new TextEncoder().encode(JSON.stringify(payload)).length>1500000) throw new Error("草稿过大");
    if(!await reviseDraft(env.DB,draft_id,expected_version,payload,await sha256Hex(JSON.stringify(payload)))) throw new Error("草稿已被并发修改");
    return {content:jsonText({status:"draft_updated",written:false,draft_id,draft_version:expected_version+1,next_call:{tool:"save_story_draft",arguments:{draft_id,expected_version:expected_version+1}}})};
  });
  server.registerTool("discard_story_draft",{
    description:"仅在用户明确要丢弃失败草稿时删除；不删除正式存档。正在提交的草稿先检查原提交，不可丢弃。",
    inputSchema:{draft_id:z.string(),expected_version:z.number().int().positive()},annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:false},
  },async({draft_id,expected_version})=>{
    const result=await env.DB.prepare("DELETE FROM worldbook_save_drafts WHERE owner_id = ? AND id = ? AND version = ? AND status = 'pending'").bind("site-owner",draft_id,expected_version).run();
    return {content:jsonText({status:result.meta.changes===1?"draft_discarded":"unchanged",written:false})};
  });
  server.registerTool("save_story_draft",{
    description:"按编号提交修正草稿，重新核对原证据及原HEAD；不绕过校验。不自动刷新快照。提交超时先inspect_commit_status，不能换编号。",
    inputSchema:{draft_id:z.string(),expected_version:z.number().int().positive()},annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },async({draft_id,expected_version})=>{
    const draft=await readDraft(env.DB,draft_id); if(!draft||draft.version!==expected_version) throw new Error("草稿版本不符");
    if(draft.status==="committed") return {content:jsonText({status:"commit_status_required",written:false,next_call:{tool:"inspect_commit_status",arguments:{world_id:draft.world_id,mutation_id:draft.mutation_id,kind:"story"}}})};
    if(draft.status==="pending" && !await claimDraft(env.DB,draft_id,expected_version)) throw new Error("草稿正在提交或已修改");
    // Unknown errors leave the claim in place: inspect the original mutation first.
    let result;
    try {
      result=await saveAutomatically(automaticSaveSchema.parse(JSON.parse(draft.payload)));
    } catch (error) {
      const diagnostic_id=crypto.randomUUID();
      const code=error instanceof Error && "code" in error && error.code === "STORAGE_READBACK_MISMATCH" ? "STORAGE_READBACK_MISMATCH" : "DRAFT_SUBMISSION_INTERRUPTED";
      console.error(JSON.stringify({event:"draft_submission_interrupted",code,diagnostic_id,draft_id,mutation_id:draft.mutation_id}));
      const receipt={status:"commit_status_required",success:false,written:null,code,diagnostic_id,draft_id,draft_version:draft.version,mutation_id:draft.mutation_id,next_call:{tool:"inspect_commit_status",arguments:{world_id:draft.world_id,mutation_id:draft.mutation_id,kind:"story"}},message:"提交中断，结果尚未确认；草稿与原编号已保留。先核对原提交，确认未写入后只用同一草稿及版本重试；不要换编号或跳过剧情校验。"};
      return {content:jsonText(receipt),structuredContent:receipt};
    }
    const receipt=result.structuredContent as Record<string,unknown>|undefined;
    try { await finishDraft(env.DB,draft.world_id,draft.mutation_id,receipt?.status==="saved"||receipt?.status==="already_saved"); } catch { return {...result,structuredContent:{...receipt,cleanup_pending:true}}; }
    return result;
  });
  server.registerTool("save_story_update", {
    title: "自动检查并保存剧情",
    description: "仅保存剧情；用户新增或修改规则用save_world_rules，读取必读规则用rule_prompt/read_world_rules。常规 RPG 存档入口，严格遵循续玩包 save_workflow.policy。手动模式仅用户要求时保存；智能模式仅按明确事件结果或关键状态变化保存，回合数、篇幅和换窗口不触发。失败自动保留云端草稿，用草稿编号修正。成功不必每次播报；不重复请求长期授权。闲聊、括号内讨论、读取资料和重复事实跳过。先读取当前续玩包，原样携带其 HEAD、分支和 source_read_version。facts 优先摘录原文；工具复用匹配、分级、证据检查和写后读回校验。证据不足、重名、设定修正或章节设计返回 needs_review，不弹卡；需要用户决定时只简短说明，用户要求手动审核才 review_story_update。超时保留同一 mutation_id 与原参数；先 inspect_commit_status，禁止换编号重复写入。",
    inputSchema: {
      ...storyDraftShape,
      mutation_id: z.string().min(8).max(160).describe("首次生成后固定；超时重试必须保持此编号和完整参数不变。"),
      expected_checkpoint_id: z.string().min(1), expected_branch_id: z.string().min(1),
      expected_read_version: z.string().min(1).max(100).describe("原样使用续玩包 source_read_version，不能自行生成。"),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (args) => saveAutomatically(args));

  server.registerTool("commit_story_update", {
    title: "确认写入剧情变化",
    description: "仅供Worldbook审核卡在用户点击确认后调用，把被勾选的变化和完整原文写入云端世界书。",
    inputSchema: {
      mutation_id: z.string().min(8).max(160),
      expected_revision: z.number().int().nonnegative().optional().describe("由审核卡自动携带；用于阻止旧审核卡覆盖较新的世界书。"),
      base_checkpoint_id: z.string().min(1).optional().describe("审核卡生成时的存档点；用于版本变化后的三方合并。"),
      ...storyUpdateBaseShape,
      changes: z.array(compatibleChangeSchema).max(100),
      unselected_change_count: z.number().int().nonnegative().max(100).optional().describe("审核卡报告的未勾选数量；只用于交接回执，不改变写入。"),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
  }, async (args) => {
    const before = await readLibrary(env.DB);
    const targetWorld = before.worlds.find((item) => item.id === args.world_id);
    if (!targetWorld) throw new Error("找不到目标世界");
    const update: StoryUpdate = { ...args, changes: args.changes.map((item) => prepareMatchedChange(targetWorld, writableChange(item))) };
    if(update.chapter_guidance && evidenceMatch(update.raw_text,update.chapter_guidance.evidence).quality==="missing") throw new Error("章节设计缺少可定位的原文依据，请重新审核。");
    return persistStoryUpdate(env, update, args.unselected_change_count);
  });

  const widgetMeta = {ui:{prefersBorder:true,csp:{connectDomains:[],resourceDomains:[]}}};
  const widgetResource = (uri:string,kind:"story-review"|"world-advance") => ({contents:[{uri,mimeType:RESOURCE_MIME_TYPE,text:kind==="story-review"?REVIEW_WIDGET_HTML:ADVANCE_WIDGET_HTML,_meta:widgetMeta}]});
  registerAppResource(server,"Worldbook剧情审核卡",REVIEW_WIDGET_URI,{description:"审核待写入的剧情变化。",_meta:widgetMeta},async()=>widgetResource(REVIEW_WIDGET_URI,"story-review"));
  registerAppResource(server,"Worldbook幕后推进审核卡",ADVANCE_WIDGET_URI,{description:"审核世界时间推进和场外结果。",_meta:widgetMeta},async()=>widgetResource(ADVANCE_WIDGET_URI,"world-advance"));
  // Cached cards remain readable without advertising the old namespace in the
  // current resource list. Only the two owned namespaces and known releases work.
  const currentRelease = Number(APP_VERSION.split(".")[1]);
  const supportedReview = new Set([currentRelease,1,16,17,18,19,20,...Array.from({length:57},(_,i)=>i+29)]);
  const supportedAdvance = new Set([currentRelease,1,...Array.from({length:57},(_,i)=>i+29)]);
  server.registerResource("Worldbook审核卡（历史引用兼容）",new ResourceTemplate("ui://{brand}/{kind}-v{release}.html",{list:undefined}),{mimeType:RESOURCE_MIME_TYPE,_meta:widgetMeta},async(uri,variables)=>{
    const brand=String(variables.brand),kind=String(variables.kind),release=String(variables.release);
    if(!["worldbook",LEGACY_NAMESPACE].includes(brand) || !/^[1-9]\d*$/.test(release) || !["story-review","world-advance"].includes(kind) || !(kind==="story-review"?supportedReview:supportedAdvance).has(Number(release))) throw new Error("不支持的审核卡引用");
    return widgetResource(uri.href,kind as "story-review"|"world-advance");
  });

  return server;
}

export async function handleMcpRequest(request: Request, env: WorldbookWorkerEnv): Promise<Response> {
  try {
    assertLocalAccess(request);
  } catch (error) {
    return apiErrorResponse(error);
  }
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { Allow: "GET, POST, DELETE, OPTIONS" } });
  if (!env.DB) return Response.json({ error: "D1 database binding is unavailable" }, { status: 503 });
  const server = createServer(env, new URL(request.url).origin);
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true, sessionIdGenerator: undefined });
  await server.connect(transport);
  return transport.handleRequest(request);
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
