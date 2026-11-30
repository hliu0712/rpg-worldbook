import { effectiveSavePolicy, savePolicyBrief } from "./save-policy";
import { mergeThreadNotes, type ThreadNote } from "./thread-tracker";
import { matchEntity, prepareMatchedChange } from "./memory-integrity";
import { projectCanonicalNames } from "./canonical";
import { normalizeEntityRef } from "./entity-ref";
import type { ReadConditions } from "./context-triggers";
import { copyChapter, validateChapterProposal, type ChapterGuidance, type ChapterProposal } from "./chapter-guidance";
import { maintainMemories, type MemoryArchive } from "./memory-maintenance";
import { makeRuleControl, validateRuleControl, type RuleControl, type RuleControlInput } from "./rule-lifecycle";
import { checkContinuation, type ContinuationState } from "./continuation-state";

export const ENTRY_TYPES = ["角色", "地点", "势力", "物品", "规则", "事件", "任务", "其他"] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];
export type MemoryTier = "low" | "medium" | "high";
export type MemoryKind = "fixed" | "state" | "event";
export type Certainty = "confirmed" | "claim" | "inference" | "disputed";

export type StateEvent = {
  id: string;
  subjectId?: string;
  subject: string;
  field: string;
  from: string;
  to: string;
  evidence: string;
  sourceName: string;
  sessionId: string;
  createdAt: string;
  visibility?: "public" | "gm_only";
  knownBy?: string[];
};

export type SecretFact = {
  id: string;
  text: string;
  knownBy: string[];
  certainty: Certainty;
  sourceEvidence: string;
  createdAt: string;
  sourceSessionId?: string;
  sourceName?: string;
};

export type AtomicFact = {
  id: string; text: string; certainty: Certainty; tier: MemoryTier; memoryKind: MemoryKind;
  knownBy: string[]; appliesTo: string[]; relatedEntityIds: string[];
  sourceEvidence: string; sourceSessionId: string; sourceName: string; createdAt: string;
  correction?: boolean;
  ledgerBacked?: boolean;
};

// Manual body edits invalidate the projection. Keep its provenance for backup,
// but fall back to the edited body instead of reading stale structured facts.
export function hasCurrentFacts(entry: WorldEntry): boolean {
  return !!entry.atomicFacts?.length && entry.factsUpdatedAt === entry.updatedAt && entry.factsContentLength === entry.content.length;
}

export type WorldClock = { tick: number; unit: "scene" | "day" | "week" | "month"; label: string };
export type OffscreenAgenda = {
  id: string; actor: string; actorId?: string; objective: string; createdAt?: string;
  resources: string[]; obstacles: string[]; progress: number;
  status: "active" | "completed" | "failed";
  visibility: "public" | "gm_only"; knownBy: string[];
  updatedAt: string;
};
export type OffscreenEvent = {
  id: string; advanceId: string; digest: string; agendaId: string; sourceSessionId?: string;
  actor: string; description: string; causes: string[];
  progressDelta: number; outcome: "progress" | "setback" | "stalled" | "completed" | "failed";
  visibility: "public" | "gm_only"; knownBy: string[];
  tick: number; label: string; createdAt: string;
};

export type Checkpoint = {
  protagonistId?: string | null;
  sceneEpoch?: string;
  continuation?: ContinuationState;
  chapterGuidance?: ChapterGuidance;
  threadNotes?: ThreadNote[];
  id: string;
  parentId: string | null;
  sessionId: string | null;
  sessionIds: string[];
  entries: WorldEntry[];
  stateEvents: StateEvent[];
  agendas?: OffscreenAgenda[];
  offscreenEvents?: OffscreenEvent[];
  clock?: WorldClock;
  currentScene: string;
  openThreads: string[];
  createdAt: string;
};

export type StoryBranch = {
  id: string;
  name: string;
  headId: string;
  checkpoints: Checkpoint[];
  updatedAt: string;
};

export type WorldEntry = {
  designFields?: import("./design-profile").DesignField[];
  ruleControl?: RuleControl;
  memoryArchive?: MemoryArchive;
  memoryRetention?: "keep";
  aliases?: string[];
  id: string;
  type: EntryType;
  title: string;
  subtitle: string;
  content: string;
  tags: string[];
  relatedEntityIds?: string[];
  triggers: string[];
  priority: number;
  mode: "keyword" | "always" | "manual";
  pinned: boolean;
  tier?: MemoryTier;
  memoryKind?: MemoryKind;
  certainty?: Certainty;
  knownBy?: string[];
  visibility?: "public" | "gm_only";
  secretFacts?: SecretFact[];
  atomicFacts?: AtomicFact[];
  factsUpdatedAt?: string;
  factsContentLength?: number;
  legacyContentLength?: number;
  activeFactsStart?: number;
  readConditions?: ReadConditions;
  appliesTo?: string[];
  sourceEvidence?: string;
  createdAt: string;
  updatedAt: string;
};

export type World = {
  savePolicy?: import("./save-policy").SavePolicy;
  chapterGuidance?: ChapterGuidance;
  chapterGuidanceHistory?: ChapterGuidance[];
  id: string;
  name: string;
  genre: string;
  premise: string;
  entries: WorldEntry[];
  stateEvents?: StateEvent[];
  agendas?: OffscreenAgenda[];
  offscreenEvents?: OffscreenEvent[];
  clock?: WorldClock;
  branches?: StoryBranch[];
  activeBranchId?: string;
  protagonistId?: string;
  legacyCheckpointProtagonistId?: string | null;
  canonicalNames?: Record<string, { title: string; aliases: string[] }>;
  mutationLog?: MutationAudit[];
};

export type MutationAudit = {
  mutationId: string; kind: "story" | "rename"; baseRevision: number; resultRevision: number;
  baseCheckpoint: string; resultCheckpoint: string; branchId: string;
  changesApplied: string[]; statesApplied: string[]; createdAt: string;
};

export type StoryEvent = { event_id: string; source_turn_id: string; status: "ongoing" | "resolved"; kind?: string; evidence?: string };

export type SessionRecord = {
  rawTextDigest?: string;
  rawTextDeferred?: boolean;
  storyEvents?: StoryEvent[];
  recordKind?: "story" | "rules" | "design";
  id: string;
  worldId: string;
  title: string;
  sourceName: string;
  rawText: string;
  summary: string;
  currentScene: string;
  openThreads: string[];
  changeCount: number;
  branchId?: string;
  mutationDigest?: string;
  automaticRequestDigest?: string;
  createdAt: string;
};

export type LibraryData = {
  version: 1;
  activeWorldId: string;
  worlds: World[];
  sessions: SessionRecord[];
  deletedWorldIds?: string[];
};

export type ExtractedChange = {
  rule_control?: RuleControlInput;
  tags?: string[];
  related_entity_ids?: string[];
  target_id?: string;
  aliases?: string[];
  conflict_kind?: "state_transition" | "correction" | "claims" | "branch_divergence" | "contradiction";
  action: "new" | "update" | "conflict";
  type: EntryType;
  title: string;
  subtitle: string;
  facts: string[];
  evidence: string;
  confidence: "high" | "medium" | "low";
  target_title: string;
  tier?: MemoryTier | "auto";
  memory_kind?: MemoryKind;
  certainty?: Certainty;
  visibility?: "public" | "gm_only";
  classification_reason?: string;
  known_by?: string[];
  applies_to?: string[];
  read_conditions?: ReadConditions;
  state_changes?: Array<{ subject_id?: string; subject: string; field: string; from?: string; to: string; evidence: string }>;
};

export type StoryUpdate = {
  story_events?: StoryEvent[];
  continuation?: ContinuationState;
  chapter_guidance?: ChapterProposal;
  mutation_id: string;
  expected_revision?: number;
  base_checkpoint_id?: string;
  world_id: string;
  source_name: string;
  raw_text: string;
  session_title: string;
  session_summary: string;
  current_scene: string;
  open_threads?: string[];
  thread_notes?: ThreadNote[];
  changes: ExtractedChange[];
  branch_id?: string;
};

export type NormalizedExtractedChange = ExtractedChange & {
  tags: string[];
  related_entity_ids: string[];
  visibility: "public" | "gm_only";
  tier: MemoryTier;
  memory_kind: MemoryKind;
  certainty: Certainty;
  classification_reason: string;
  known_by: string[];
  applies_to: string[];
  state_changes: Array<{ subject_id?: string; subject: string; field: string; from?: string; to: string; evidence: string }>;
};

export const DEFAULT_LIBRARY: LibraryData = {
  version: 1,
  activeWorldId: "world-mistport",
  sessions: [{
    id: "session-12",
    worldId: "world-mistport",
    title: "第十二幕：退潮后的邀约",
    sourceName: "示例剧情",
    rawText: "玩家在退潮钟第一次响起时抵达下城，救下被商会水手追赶的少年洛恩。艾拉拉提出交易。",
    summary: "玩家救下洛恩；艾拉拉希望用王室档案入口的情报交换无眠黑戒，双方约定在无名酒馆再次见面。",
    currentScene: "雾港下城，第一次涨潮钟刚刚响过。",
    openThreads: ["找到旧海关的第三把钥匙", "确认艾拉拉真正想交换黑戒的原因", "安置躲在旧灯塔的洛恩"],
    changeCount: 4,
    createdAt: "2026-08-25T02:28:00.000Z",
  }],
  worlds: [{
    id: "world-mistport",
    name: "雾港纪事",
    genre: "黑暗奇幻 · 航海悬疑",
    premise: "在终年被雾海包围的北境，退潮会显露被旧王朝遗弃的城市。玩家正追查一枚会盗取记忆的黑戒，并逐渐卷入灰潮商会与深潮信徒的百年契约。",
    entries: [
      { id: "entry-rule", type: "规则", title: "叙事基调与世界规则", subtitle: "所有场景必须遵守的底层约束", content: "整体基调克制、潮湿且充满道德灰度。魔法必定需要代价；预言只能指出可能性，不能直接给出答案。角色不能读心，NPC 的行动必须来自其已知信息、欲望与恐惧。", tags: ["核心", "不可违背"], triggers: [], priority: 100, mode: "always", pinned: true, createdAt: "2026-08-19T09:00:00.000Z", updatedAt: "2026-08-25T01:12:00.000Z" },
      { id: "entry-mistport", type: "地点", title: "雾港下城", subtitle: "潮汐之下的旧城区", content: "每天只在退潮后的四小时露出水面。建筑以锈蚀铁桥相连，街灯使用蓝色鲸油。涨潮钟响三次后仍未离开的人，会被视为自愿献给深潮。旧海关地下藏有通往王室档案库的密道。", tags: ["当前场景", "危险"], triggers: ["雾港", "下城", "旧海关"], priority: 90, mode: "keyword", pinned: true, createdAt: "2026-08-20T10:00:00.000Z", updatedAt: "2026-08-25T02:10:00.000Z" },
      { id: "entry-elara", type: "角色", title: "艾拉拉·雾港", subtitle: "灰潮商会 · 情报贩子", content: "艾拉拉掌握灰潮商会的地下航线。她从不直接说谎，但会故意省略最危险的部分。左手戴着无法摘下的黑曜石戒指。她真正的目标是让妹妹从商会名单上消失。", tags: ["盟友", "秘密"], triggers: ["艾拉拉"], priority: 85, mode: "keyword", pinned: false, createdAt: "2026-08-20T11:00:00.000Z", updatedAt: "2026-08-24T22:30:00.000Z" },
      { id: "entry-ring", type: "物品", title: "无眠黑戒", subtitle: "封存记忆的王室遗物", content: "持有者入睡时，戒指会保存一段记忆，并以陌生人的梦境归还。每使用三次，持有者会永久忘记一个与自己有关的名字。", tags: ["任务物品", "诅咒"], triggers: ["黑戒", "无眠黑戒"], priority: 88, mode: "keyword", pinned: false, createdAt: "2026-08-21T07:00:00.000Z", updatedAt: "2026-08-24T20:00:00.000Z" },
      { id: "entry-greytide", type: "势力", title: "灰潮商会", subtitle: "控制北境航路的贸易同盟", content: "表面经营香料与鲸油，实际垄断雾海中的安全航线。商会不效忠任何王国，只服从每七年一次的灰潮议会。", tags: ["中立", "秘密组织"], triggers: ["灰潮商会"], priority: 72, mode: "keyword", pinned: false, createdAt: "2026-08-21T12:00:00.000Z", updatedAt: "2026-08-23T08:00:00.000Z" },
      { id: "entry-quest", type: "任务", title: "旧海关的第三把钥匙", subtitle: "进行中 · 找到档案库入口", content: "已获得铜钥匙与鲸骨钥匙。第三把钥匙据说藏在涨潮时仍营业的无名酒馆。完成条件是进入旧海关地下，但钥匙的具体位置仍未知。", tags: ["主线", "进行中"], triggers: ["第三把钥匙", "旧海关"], priority: 82, mode: "keyword", pinned: true, createdAt: "2026-08-23T09:00:00.000Z", updatedAt: "2026-08-25T02:20:00.000Z" },
    ],
  }],
};

export function cloneDefaultLibrary(): LibraryData {
  return JSON.parse(JSON.stringify(DEFAULT_LIBRARY)) as LibraryData;
}

export function makeId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

export function normalizeLibrary(value: unknown): LibraryData | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Partial<LibraryData>;
  if (data.version !== 1 || !Array.isArray(data.worlds) || data.worlds.length === 0 || typeof data.activeWorldId !== "string") return null;
  const deletedWorldIds = Array.isArray(data.deletedWorldIds) ? data.deletedWorldIds.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
  const deleted = new Set(deletedWorldIds);
  const worlds = data.worlds.filter((world) => world?.id && !deleted.has(world.id)).map(world => {
    const policy=world.savePolicy;
    if(policy && (!["manual","smart"].includes(policy.mode) || !Number.isSafeInteger(policy.version) || policy.version<1 || typeof policy.updatedAt!=="string")) { const {savePolicy:invalid,...rest}=world; void invalid; return rest; }
    return world;
  });
  if (!worlds.length) return null;
  return {
    version: 1,
    activeWorldId: worlds.some((world) => world.id === data.activeWorldId) ? data.activeWorldId : worlds[0].id,
    worlds,
    sessions: Array.isArray(data.sessions) ? data.sessions.filter((session) => !deleted.has(session.worldId)) : [],
    ...(deletedWorldIds.length ? { deletedWorldIds: [...deleted] } : {}),
  };
}

export function deleteWorldFromLibrary(library: LibraryData, worldId: string): LibraryData {
  if (!library.worlds.some((world) => world.id === worldId)) throw new Error("找不到目标世界，请刷新后重试");
  if (library.worlds.length <= 1) throw new Error("至少需要保留一个世界");
  const worlds = library.worlds.filter((world) => world.id !== worldId);
  return {
    ...library,
    activeWorldId: library.activeWorldId === worldId ? worlds[0].id : library.activeWorldId,
    worlds,
    sessions: library.sessions.filter((session) => session.worldId !== worldId),
    deletedWorldIds: [...new Set([...(library.deletedWorldIds ?? []), worldId])],
  };
}

export function mergeLibraries(local: LibraryData, remote: LibraryData): LibraryData {
  const deleted = new Set([...(local.deletedWorldIds ?? []), ...(remote.deletedWorldIds ?? [])]);
  const remoteWorlds = new Map(remote.worlds.filter((world) => !deleted.has(world.id)).map((world) => [world.id, world]));
  const worlds = local.worlds.filter((world) => !deleted.has(world.id)).map((localWorld) => {
    const remoteWorld = remoteWorlds.get(localWorld.id);
    if (!remoteWorld) return localWorld;
    remoteWorlds.delete(localWorld.id);
    const entries = new Map(remoteWorld.entries.map((entry) => [entry.id, entry]));
    for (const localEntry of localWorld.entries) {
      const remoteEntry = entries.get(localEntry.id);
      if (!remoteEntry || localEntry.updatedAt >= remoteEntry.updatedAt) entries.set(localEntry.id, localEntry);
    }
    const branches = new Map((remoteWorld.branches ?? []).map((branch) => [branch.id, branch]));
    for (const branch of localWorld.branches ?? []) {
      const previous = branches.get(branch.id);
      if (!previous || branch.updatedAt > previous.updatedAt) branches.set(branch.id, branch);
    }
    const selectedWorld = (localWorld.branches ?? []).length && (remoteWorld.branches ?? []).length
      ? latestBranchTimestamp(localWorld) > latestBranchTimestamp(remoteWorld) ? localWorld : remoteWorld
      : (localWorld.branches ?? []).length ? localWorld : remoteWorld;
    const selectedBranch = [...branches.values()].find((branch) => branch.id === selectedWorld.activeBranchId);
    const head = selectedBranch?.checkpoints.find((checkpoint) => checkpoint.id === selectedBranch.headId);
    return {
      ...remoteWorld, ...selectedWorld,
      savePolicy: (localWorld.savePolicy?.version ?? 0) > (remoteWorld.savePolicy?.version ?? 0) ? localWorld.savePolicy : remoteWorld.savePolicy,
      activeBranchId: selectedWorld.activeBranchId,
      branches: [...branches.values()],
      entries: head?.entries ?? [...entries.values()],
      stateEvents: head?.stateEvents ?? selectedWorld.stateEvents ?? [],
      chapterGuidance:copyChapter(head ? head.chapterGuidance : selectedWorld.chapterGuidance),
      chapterGuidanceHistory:[...new Map([...(remoteWorld.chapterGuidanceHistory??[]),...(localWorld.chapterGuidanceHistory??[])].map((chapter)=>[chapter.revisionId,copyChapter(chapter)!])).values()],
    };
  });
  worlds.push(...remoteWorlds.values());
  // Two stale devices may each remove a different world. Never produce an invalid
  // empty library or silently erase the last world from the authoritative cloud.
  if (!worlds.length) return remote;

  const sessions = new Map(remote.sessions.filter((session) => !deleted.has(session.worldId)).map((session) => [session.id, session]));
  for (const session of local.sessions) if (!deleted.has(session.worldId) && !sessions.has(session.id)) sessions.set(session.id, session);
  const activeWorldId = worlds.some((world) => world.id === local.activeWorldId) ? local.activeWorldId : worlds.some((world) => world.id === remote.activeWorldId) ? remote.activeWorldId : worlds[0].id;
  return { version: 1, activeWorldId, worlds, sessions: [...sessions.values()], ...(deleted.size ? { deletedWorldIds: [...deleted] } : {}) };
}

function latestBranchTimestamp(world: World): string {
  return (world.branches ?? []).reduce((latest, branch) => branch.updatedAt > latest ? branch.updatedAt : latest, "");
}

export function copyEntries(entries: WorldEntry[]): WorldEntry[] {
  return entries.map((entry) => ({ ...entry, designFields:entry.designFields?.map(field=>({...field})), ruleControl: entry.ruleControl ? structuredClone(entry.ruleControl) : undefined, memoryArchive: entry.memoryArchive ? { ...entry.memoryArchive, sourceFactIds: [...entry.memoryArchive.sourceFactIds], sourceSessionIds: [...entry.memoryArchive.sourceSessionIds] } : undefined, readConditions: entry.readConditions ? Object.fromEntries(Object.entries(entry.readConditions).map(([kind, conditions]) => [kind, conditions.map((condition) => ({ ...condition }))])) : undefined, aliases: entry.aliases ? [...entry.aliases] : undefined, tags: [...entry.tags], relatedEntityIds: [...(entry.relatedEntityIds ?? [])], triggers: [...entry.triggers], knownBy: [...(entry.knownBy ?? [])], appliesTo: [...(entry.appliesTo ?? [])], atomicFacts: entry.atomicFacts?.map((fact) => ({ ...fact, knownBy: [...fact.knownBy], appliesTo: [...fact.appliesTo], relatedEntityIds: [...fact.relatedEntityIds] })), secretFacts: entry.secretFacts?.map((fact) => ({ ...fact, knownBy: [...fact.knownBy] })) }));
}

function copyEvents(events: StateEvent[]): StateEvent[] { return events.map((event) => ({ ...event, ...(event.knownBy ? { knownBy: [...event.knownBy] } : {}) })); }
function copyAgendas(agendas: OffscreenAgenda[]): OffscreenAgenda[] { return agendas.map((agenda) => ({ ...agenda, resources: [...agenda.resources], obstacles: [...agenda.obstacles], knownBy: [...agenda.knownBy] })); }
function copyOffscreenEvents(events: OffscreenEvent[]): OffscreenEvent[] { return events.map((event) => ({ ...event, causes: [...event.causes], knownBy: [...event.knownBy] })); }

export function ensureWorldBranches(world: World, sessions: SessionRecord[] = []): World {
  if (world.branches?.length && world.activeBranchId) {
    // Old checkpoints shared one world-level choice. Freeze that fallback
    // before the first branch-local change, including an explicit clearing.
    if (world.legacyCheckpointProtagonistId === undefined && activeCheckpoint(world)?.protagonistId === undefined)
      return { ...world, legacyCheckpointProtagonistId: world.protagonistId ?? null };
    return world;
  }
  const now = new Date().toISOString();
  const mainId = `branch-${world.id}-main`;
  const historicalSessions = sessions.filter((session) => session.worldId === world.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const latestSession = historicalSessions.at(-1);
  const checkpoint: Checkpoint = {
    protagonistId: world.protagonistId ?? null,
    id: `checkpoint-${world.id}-root`, parentId: null, sessionId: null, chapterGuidance: copyChapter(world.chapterGuidance),
    sessionIds: historicalSessions.map((session) => session.id),
    entries: copyEntries(world.entries), stateEvents: copyEvents(world.stateEvents ?? []),
    agendas: copyAgendas(world.agendas ?? []), offscreenEvents: copyOffscreenEvents(world.offscreenEvents ?? []), clock: { ...(world.clock ?? { tick: 0, unit: "scene", label: "开局" }) },
    currentScene: latestSession?.currentScene ?? "",
    openThreads: latestSession?.openThreads ?? [],
    createdAt: now,
  };
  return { ...world, activeBranchId: mainId, stateEvents: world.stateEvents ?? [], agendas: world.agendas ?? [], offscreenEvents: world.offscreenEvents ?? [], clock: checkpoint.clock, branches: [{ id: mainId, name: "主线", headId: checkpoint.id, checkpoints: [checkpoint], updatedAt: now }] };
}

export function activeCheckpoint(world: World): Checkpoint | null {
  const branch = world.branches?.find((item) => item.id === world.activeBranchId);
  return branch?.checkpoints.find((item) => item.id === branch.headId) ?? null;
}

export function currentState(world: World): StateEvent[] {
  const latest = new Map<string, StateEvent>();
  for (const event of world.stateEvents ?? []) latest.set(stateIdentity(event), event);
  return [...latest.values()];
}

export function stateIdentity(state: { subjectId?: string; subject?: string; subject_id?: string; field: string }): string {
  return `${state.subjectId ?? state.subject_id ?? state.subject?.normalize("NFKC").trim().toLocaleLowerCase() ?? ""}::${state.field.normalize("NFKC").trim().toLocaleLowerCase()}`;
}

export function effectiveCertainty(entry: WorldEntry): Certainty | "mixed" {
  if (entry.visibility === "gm_only" && entry.secretFacts?.length) {
    const values=new Set(entry.secretFacts.map((fact)=>fact.certainty));
    if(entry.content.trim()) values.add(entry.certainty??"confirmed");
    if(values.size>1) return "mixed";
    return [...values][0];
  }
  const labels = ["【已确认】", "【角色声称】", "【推测】", "【争议】"];
  const present = labels.filter((label) => entry.content.includes(label));
  if (present.length > 1 || (present.length && !entry.content.trimStart().startsWith("- 【") && present[0] !== "【已确认】")) return "mixed";
  return entry.certainty ?? "confirmed";
}

function checkpointProtagonist(world: World, point: Checkpoint) {
  const id = point.protagonistId === undefined ? world.legacyCheckpointProtagonistId : point.protagonistId;
  return point.entries.find(entry => entry.id === id && entry.type === "角色")?.id;
}

export function resolveProtagonist(world: World) {
  if (world.protagonistId) return world.entries.find(entry => entry.id === world.protagonistId && entry.type === "角色");
  const tagged = world.entries.filter(entry => entry.type === "角色" && (entry.tags.includes("主角") || entry.subtitle.includes("主角")));
  return tagged.length === 1 ? tagged[0] : undefined;
}

export function createStoryBranch(world: World, name: string, checkpointId?: string): World {
  const ready = ensureWorldBranches(world);
  const source = ready.branches!.flatMap((branch) => branch.checkpoints).find((item) => item.id === (checkpointId ?? activeCheckpoint(ready)?.id));
  if (!source) throw new Error("找不到要分支的存档点");
  const now = new Date().toISOString();
  const root: Checkpoint = { ...source, protagonistId: checkpointProtagonist(ready, source) ?? null, sceneEpoch: source.sceneEpoch ?? source.id, chapterGuidance:copyChapter(source.chapterGuidance), id: makeId("checkpoint"), parentId: null, entries: copyEntries(source.entries), stateEvents: copyEvents(source.stateEvents), agendas: copyAgendas(source.agendas ?? []), offscreenEvents: copyOffscreenEvents(source.offscreenEvents ?? []), clock: source.clock ? { ...source.clock } : undefined, createdAt: now };
  const branch: StoryBranch = { id: makeId("branch"), name: name.trim() || "新世界线", headId: root.id, checkpoints: [root], updatedAt: now };
  return updateWorkingCheckpoint(projectCanonicalNames({ ...ready, protagonistId: root.protagonistId ?? undefined, chapterGuidance:copyChapter(root.chapterGuidance), activeBranchId: branch.id, branches: [...ready.branches!, branch], entries: copyEntries(root.entries), stateEvents: copyEvents(root.stateEvents), agendas: copyAgendas(root.agendas ?? []), offscreenEvents: copyOffscreenEvents(root.offscreenEvents ?? []), clock: root.clock ? { ...root.clock } : undefined }));
}

export function switchStoryBranch(world: World, branchId: string): World {
  const ready = ensureWorldBranches(world);
  const branch = ready.branches!.find((item) => item.id === branchId);
  const head = branch?.checkpoints.find((item) => item.id === branch.headId);
  if (!head) throw new Error("找不到这条世界线");
  return updateWorkingCheckpoint(projectCanonicalNames({ ...ready, protagonistId: checkpointProtagonist(ready, head), chapterGuidance:copyChapter(head.chapterGuidance), activeBranchId: branchId, entries: copyEntries(head.entries), stateEvents: copyEvents(head.stateEvents), agendas: copyAgendas(head.agendas ?? []), offscreenEvents: copyOffscreenEvents(head.offscreenEvents ?? []), clock: head.clock ? { ...head.clock } : undefined }));
}

export function rewindStoryBranch(world: World): World {
  const ready = ensureWorldBranches(world);
  const branch = ready.branches!.find((item) => item.id === ready.activeBranchId)!;
  const head = activeCheckpoint(ready)!;
  const parent = branch.checkpoints.find((item) => item.id === head.parentId);
  if (!parent) throw new Error("已经回到这条世界线的起点");
  const branches = ready.branches!.map((item) => item.id === branch.id ? { ...item, headId: parent.id, updatedAt: new Date().toISOString() } : item);
  return { ...ready, protagonistId: checkpointProtagonist(ready, parent), chapterGuidance:copyChapter(parent.chapterGuidance), branches, entries: copyEntries(parent.entries), stateEvents: copyEvents(parent.stateEvents), agendas: copyAgendas(parent.agendas ?? []), offscreenEvents: copyOffscreenEvents(parent.offscreenEvents ?? []), clock: parent.clock ? { ...parent.clock } : undefined };
}

export function updateWorkingCheckpoint(world: World): World {
  const currentBranches = world.branches;
  if (!currentBranches?.length || !world.activeBranchId) return world;
  const head = activeCheckpoint(world);
  if (!head) return world;
  if (world.protagonistId && !world.entries.some(entry => entry.id === world.protagonistId && entry.type === "角色"))
    world = { ...world, protagonistId: undefined };
  if ((checkpointProtagonist(world, head) === world.protagonistId && JSON.stringify(head.chapterGuidance) === JSON.stringify(world.chapterGuidance) && JSON.stringify(head.entries) === JSON.stringify(world.entries) && JSON.stringify(head.stateEvents) === JSON.stringify(world.stateEvents ?? []) && JSON.stringify(head.agendas ?? []) === JSON.stringify(world.agendas ?? []) && JSON.stringify(head.offscreenEvents ?? []) === JSON.stringify(world.offscreenEvents ?? []) && JSON.stringify(head.clock ?? null) === JSON.stringify(world.clock ?? null))) return world;
  const now = new Date().toISOString();
  const checkpoint: Checkpoint = {
    protagonistId: world.protagonistId ?? null,
    id: makeId("checkpoint"), parentId: head.id, sessionId: null, chapterGuidance:copyChapter(world.chapterGuidance),
    sessionIds: [...head.sessionIds], entries: copyEntries(world.entries), stateEvents: copyEvents(world.stateEvents ?? []),
    agendas: copyAgendas(world.agendas ?? []), offscreenEvents: copyOffscreenEvents(world.offscreenEvents ?? []), clock: world.clock ? { ...world.clock } : undefined,
    sceneEpoch: head.sceneEpoch ?? head.id, continuation: structuredClone(head.continuation), currentScene: head.currentScene, openThreads: [...head.openThreads], threadNotes: head.threadNotes?.map((note) => ({ ...note, tags: [...note.tags], related_entity_ids: [...note.related_entity_ids], known_by: [...note.known_by] })), createdAt: now,
  };
  const branches = currentBranches.map((branch) => branch.id !== world.activeBranchId ? branch : ({
    ...branch,
    headId: checkpoint.id, updatedAt: now,
    checkpoints: [...branch.checkpoints, checkpoint].slice(-40),
  }));
  return { ...world, branches };
}

export function createWorldInLibrary(library: LibraryData, name: string, genre: string, premise: string): { library: LibraryData; world: World } {
  const now = new Date().toISOString();
  const world: World = {
    id: makeId("world"),
    savePolicy: {mode:"smart", version:1, updatedAt:now},
    name,
    genre,
    premise,
    entries: [{
      id: makeId("entry"),
      type: "规则",
      title: "叙事边界",
      subtitle: "AI 不能违背的规则",
      content: "尚未设定。",
      tags: ["核心"],
      triggers: [],
      priority: 100,
      mode: "always",
      pinned: true,
      createdAt: now,
      updatedAt: now,
    }],
  };
  return {
    world,
    library: { ...library, activeWorldId: world.id, worlds: [...library.worlds, world] },
  };
}

export function defaultTierForChange(change: ExtractedChange): MemoryTier {
  return automaticMemoryTier(change).applied;
}

export type ClassificationAudit = {
  requested: MemoryTier | "auto";
  applied: MemoryTier;
  changed: boolean;
  reason: string;
};

const HIGH_TIER_CUES = /(?:不可违背|不得违反|任何场景|始终遵守|永久(?:失去|改变|有效)|核心身份|真实身份|世界底层|叙事规则|非保底|唯一(?:目标|弱点|继承人)|出生(?:日期|年份|地)|血缘)/;
const INCIDENTAL_CUES = /(?:临时装饰|今日装饰|换了新旗帜|闲聊|寒暄|路过|随后去了|喝了(?:一杯|杯)|吃了(?:一顿|顿)|买了(?:一杯|杯)|天气晴朗)/;
const CONSEQUENCE_CUES = /(?:任务|承诺|契约|约定|线索|钥匙|秘密|死亡|失踪|战争|袭击|签署|协议|背叛|结盟|受伤|追捕|发现|决定|禁止|不得|必须|获得|丢失|救|杀|战斗|导致|因此|并|却|但|[，,；;])/;

// Classify the actual facts, not the model's self-reported importance, tags or
// classification_reason. Unknown details stay medium rather than guessing low.
function automaticMemoryTier(change: ExtractedChange, existing?: WorldEntry): { applied: MemoryTier; reason: string } {
  const kind = change.memory_kind ?? existing?.memoryKind ?? defaultMemoryKindForChange(change);
  const facts = change.facts.join(" ");
  if (existing && kind === "fixed" && effectiveMemoryTier(existing) === "high") {
    return { applied: "high", reason: "更新已有核心记忆；新增局部事实不会降低原有已确认设定的重要性，新事实的确定程度仍单独保留。" };
  }
  if (kind === "state") return { applied: "medium", reason: "当前状态由状态账本按实体加载，无需占用全局高优先级。" };
  if (change.confidence === "low") return { applied: "low", reason: "提取可信度较低，只在相关检索中核对，不能占用每轮必读位置。" };
  if (change.certainty !== "confirmed") return { applied: kind === "event" ? "low" : "medium", reason: "未确认、推测或争议内容只按相关范围读取，不能作为每轮必读的确定事实。" };
  const incidental = change.facts.length > 0 && change.facts.every((fact) => INCIDENTAL_CUES.test(fact) && !CONSEQUENCE_CUES.test(fact));
  if (kind === "event") return { applied: incidental ? "low" : "medium", reason: incidental ? "明确属于没有持续后果的日常片段，保留供相关检索，不每轮加载。" : "历史事件可能影响相关剧情，按实体和场景读取，不每轮无条件加载。" };
  if (change.facts.length && change.confidence === "high" && (HIGH_TIER_CUES.test(facts) || (change.type === "规则" && !change.applies_to?.length))) {
    return { applied: "high", reason: "已确认的事实包含跨场景长期约束或核心身份，需持续进入续玩上下文。" };
  }
  if (incidental && (change.type === "其他" || change.type === "地点")) return { applied: "low", reason: "明确属于临时场景细节，保留供相关检索。" };
  return { applied: "medium", reason: change.type === "规则" && change.applies_to?.length ? "规则仅约束指定范围，进入相关场景时读取。" : "主要在涉及该实体或场景时读取；缺少全局约束依据时不升高，也不将未知细节当作琐事。" };
}

export function effectiveMemoryTier(entry: WorldEntry): MemoryTier {
  if (entry.visibility === "gm_only" && entry.tier === "high" && (entry.memoryKind ?? "fixed") === "fixed" && entry.secretFacts?.some((fact) => fact.certainty === "confirmed" && ((entry.type === "规则" && !entry.appliesTo?.length) || HIGH_TIER_CUES.test(fact.text)))) return "high";
  if (hasCurrentFacts(entry) && entry.atomicFacts!.slice(entry.activeFactsStart ?? 0).some((fact) => fact.tier === "high" && fact.certainty === "confirmed" && fact.memoryKind === "fixed" && !fact.appliesTo.length)) return "high";
  const certainty = effectiveCertainty(entry);
  if (certainty === "mixed" && entry.tier === "high" && (entry.memoryKind ?? "fixed") === "fixed") {
    // Reading the card is important because of its confirmed core, not because
    // appended claims became true. Keep effectiveCertainty=mixed and all labels.
    const confirmedLines = entry.content.split("\n").filter((line) => /^-\s*【已确认】/.test(line));
    const legacy = entry.content.split(/\n\n【/)[0];
    if ((entry.certainty ?? "confirmed") === "confirmed" && !/【(?:已确认|角色声称|推测|争议)】/.test(legacy)) confirmedLines.push(legacy);
    const confirmed = confirmedLines.join(" ").trim();
    if (confirmed && ((entry.type === "规则" && !entry.appliesTo?.length) || HIGH_TIER_CUES.test(confirmed))) return "high";
  }
  if (certainty !== "confirmed") return entry.tier === "low" || entry.memoryKind === "event" ? "low" : "medium";
  if (entry.memoryKind === "state") return "medium";
  if (entry.memoryKind === "event") return entry.tier === "low" || (!entry.tier && entry.priority < 50) ? "low" : "medium";
  const requested = entry.tier ?? (entry.mode === "always" || entry.priority >= 90 ? "high" : entry.priority >= 60 ? "medium" : "low");
  if (requested !== "high") return requested;
  const qualifiesHigh = (entry.type === "规则" && !entry.appliesTo?.length) || entry.mode === "always" || HIGH_TIER_CUES.test(entry.content);
  if (qualifiesHigh) return "high";
  return requested === "high" ? "medium" : requested;
}

export function auditMemoryTier(change: NormalizedExtractedChange, existing?: WorldEntry, requested: MemoryTier | "auto" = change.tier): ClassificationAudit {
  const automatic = automaticMemoryTier(change, existing);
  if (requested === "auto") return { requested, ...automatic, changed: false };
  if (existing && change.memory_kind === "fixed" && automatic.applied === "high") return { requested, ...automatic, changed: requested !== "high" };
  if (change.confidence === "low") return { requested, applied: automatic.applied, changed: requested !== automatic.applied, reason: automatic.reason };
  if (change.certainty !== "confirmed") {
    const applied = requested === "low" || change.memory_kind === "event" ? "low" : "medium";
    return { requested, applied, changed: requested !== applied, reason: "未确认、推测或争议内容不能成为每轮必读记忆。" };
  }
  if (change.memory_kind === "state") {
    return { requested, applied: "medium", changed: requested !== "medium", reason: "当前状态由状态账本按实体加载，无需占用全局高优先级。" };
  }
  if (change.memory_kind === "event") {
    const applied = requested === "low" ? "low" : "medium";
    return { requested, applied, changed: requested !== applied, reason: "历史事件按场景检索，不应在每轮无条件加载。" };
  }
  const qualifiesHigh = automatic.applied === "high";
  if (requested === "high" && !qualifiesHigh) {
    return { requested, applied: "medium", changed: true, reason: "未发现跨场景长期约束或核心身份依据，系统降为场景相关。" };
  }
  if (requested !== "high" && qualifiesHigh) {
    return { requested, applied: "high", changed: true, reason: "内容包含跨场景长期约束或核心身份，系统提升为每轮必读。" };
  }
  return { requested, applied: requested, changed: false, reason: requested === "high" ? "已确认属于跨场景长期约束或核心身份。" : requested === "low" ? "只在精确检索时需要。" : "主要在涉及该实体或场景时读取。" };
}

export function defaultMemoryKindForChange(change: ExtractedChange): MemoryKind {
  if (change.state_changes?.length || change.type === "任务") return "state";
  if (change.type === "事件") return "event";
  return "fixed";
}

export function defaultClassificationReason(change: ExtractedChange): string {
  const tier = !change.tier || change.tier === "auto" ? defaultTierForChange(change) : change.tier;
  const memoryKind = change.memory_kind ?? defaultMemoryKindForChange(change);
  const certainty = change.certainty ?? "disputed";
  const importance = tier === "high" ? "会持续约束后续剧情" : tier === "low" ? "只需在相关检索时读取" : "主要在相关场景中读取";
  const lifespan = memoryKind === "state" ? "属于会被后续变化取代的当前状态" : memoryKind === "event" ? "属于已经发生的历史事件" : "属于相对稳定的固定设定";
  const truth = certainty === "confirmed" ? "且有叙事确认" : certainty === "claim" ? "但目前只是角色声称" : certainty === "inference" ? "但目前属于上下文推断" : "且真实性仍有争议";
  return `${lifespan}，${importance}，${truth}。`;
}

function uniqueStrings(values: string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
}

// Match against the card's own evidence, never against the whole session: a
// background mention elsewhere in a long transcript is not a card relation.
export function inferChangeRelations(world: World, change: ExtractedChange, pending: ExtractedChange[] = []) {
  const body = [change.title, change.subtitle, ...change.facts, change.evidence,
    ...(change.known_by ?? []), ...(change.applies_to ?? []),
    ...(change.state_changes ?? []).flatMap((state) => [state.subject, state.to])]
    .join(" ").normalize("NFKC").toLocaleLowerCase();
  const ownId = change.target_id;
  const related = world.entries.filter((entry) => entry.id !== ownId &&
    [entry.title, ...(entry.aliases ?? [])].some((name) => name.length >= 2 && body.includes(name.normalize("NFKC").toLocaleLowerCase())))
    .slice(0, 12);
  const explicitIds = (change.related_entity_ids ?? []).filter((id) => id !== ownId && world.entries.some((entry) => entry.id === id));
  const ids = uniqueStrings([...explicitIds, ...related.map((entry) => entry.id)]).slice(0, 12);
  const names = ids.map((id) => world.entries.find((entry) => entry.id === id)!);
  return {
    tags: uniqueStrings([...(change.tags ?? []), `类别:${change.type}`, ...names.map((entry) => `${entry.type}:${entry.title}`),
      ...pending.filter((entry) => entry !== change && entry.title !== change.title &&
        [entry.title, ...(entry.aliases ?? [])].some((name) => name.length >= 2 && body.includes(name.normalize("NFKC").toLocaleLowerCase())))
        .map((entry) => `${entry.type}:${entry.title}`)]).slice(0, 24),
    related_entity_ids: ids,
  };
}

export function normalizeExtractedChange(change: ExtractedChange, existing?: WorldEntry): NormalizedExtractedChange {
  return {
    ...change,
    title: change.title.trim(),
    subtitle: change.subtitle.trim(),
    target_title: change.target_title.trim(),
    facts: uniqueStrings(change.facts),
    tags: uniqueStrings(change.tags).slice(0, 24),
    related_entity_ids: uniqueStrings(change.related_entity_ids).slice(0, 12),
    evidence: change.evidence.trim(),
    tier: !change.tier || change.tier === "auto" ? automaticMemoryTier(change, existing).applied : change.tier,
    memory_kind: change.memory_kind ?? existing?.memoryKind ?? defaultMemoryKindForChange(change),
    // Missing certainty is unsafe: an older/stale client must not silently turn a claim into fact.
    certainty: change.certainty ?? "disputed",
    visibility: change.visibility ?? "public",
    classification_reason: change.classification_reason?.trim() || defaultClassificationReason(change),
    known_by: uniqueStrings(change.known_by),
    applies_to: uniqueStrings(change.applies_to),
    state_changes: (change.state_changes ?? []).map((state) => ({
      ...state,
      subject: state.subject.trim(),
      field: state.field.trim(),
      from: state.from?.trim() || undefined,
      to: state.to.trim(),
      evidence: state.evidence.trim(),
    })),
  };
}

function legacySessionMatchesUpdate(session: SessionRecord, update: StoryUpdate): boolean {
  return !update.chapter_guidance && update.continuation === undefined && session.worldId === update.world_id
    && session.sourceName === update.source_name
    && session.rawText === update.raw_text
    && session.title === update.session_title
    && session.summary === update.session_summary
    && session.currentScene === update.current_scene
    && JSON.stringify(session.openThreads) === JSON.stringify(update.open_threads);
}

export function applyStoryUpdate(
  library: LibraryData,
  update: StoryUpdate,
  options: { currentRevision?: number; mutationDigest?: string; recordKind?: "story" | "rules" | "design" } = {},
): { library: LibraryData; alreadyCommitted: boolean; changeCount: number; rebased: boolean } {
  const worldIndex = library.worlds.findIndex((world) => world.id === update.world_id);
  if (worldIndex < 0) throw new Error("找不到要更新的世界");
  const world = ensureWorldBranches(library.worlds[worldIndex], library.sessions);
  if (update.branch_id && update.branch_id !== world.activeBranchId) throw new Error("世界线已经切换，请重新读取当前世界线后再审核");
  const sessionId = `session-${update.mutation_id}`;
  const existingSession = library.sessions.find((session) => session.id === sessionId);
  if (existingSession) {
    if (existingSession.worldId !== update.world_id || existingSession.branchId !== world.activeBranchId) throw new Error("本轮标识已经用于另一条世界线，请重新生成审核卡");
    if (!activeCheckpoint(world)?.sessionIds.includes(sessionId)) throw new Error("本轮剧情已被撤回，请重新生成审核卡而不是重放旧写入");
    if (existingSession.mutationDigest && options.mutationDigest && existingSession.mutationDigest !== options.mutationDigest) {
      throw new Error("同一 mutation_id 对应了不同内容，已拒绝覆盖；请为新内容生成新的审核卡");
    }
    if (!existingSession.mutationDigest && !legacySessionMatchesUpdate(existingSession, update)) {
      throw new Error("同一 mutation_id 已被旧版本内容使用，且本次内容不同；请为新内容生成新的审核卡");
    }
    return { library, alreadyCommitted: true, changeCount: existingSession.changeCount, rebased: false };
  }
  let rebased = false;
  let effectiveScene = update.current_scene;
  let effectiveThreads = [...(update.open_threads ?? activeCheckpoint(world)!.openThreads)];
  let threadBase: Checkpoint | undefined;
  let effectiveChanges = update.changes.map((change) => ({ ...change,
    target_id: change.target_id ? normalizeEntityRef(world, change.target_id) : undefined,
    state_changes: change.state_changes?.map((state) => ({ ...state, subject_id: state.subject_id ? normalizeEntityRef(world, state.subject_id) : undefined })),
  }));
  if (update.expected_revision !== undefined && options.currentRevision !== undefined && update.expected_revision !== options.currentRevision) {
    if (update.expected_revision > options.currentRevision) throw new Error("审核卡来自未来版本，已拒绝写入");
    if (!update.base_checkpoint_id) throw new Error(`审核卡基于版本 ${update.expected_revision}，当前为 ${options.currentRevision}，且旧审核卡没有安全重放信息；请重新生成审核卡`);
    const branch = world.branches!.find((item) => item.id === world.activeBranchId)!;
    const base = branch.checkpoints.find((point) => point.id === update.base_checkpoint_id);
    const head = activeCheckpoint(world)!;
    const ancestors = new Set<string>();
    let cursor: Checkpoint | undefined = head;
    while (cursor) {
      ancestors.add(cursor.id);
      cursor = cursor.parentId ? branch.checkpoints.find((point) => point.id === cursor!.parentId) : undefined;
    }
    if (!base || !ancestors.has(base.id)) throw new Error("审核卡对应的存档点已不在当前世界线祖先链上，请重新生成审核卡");
    if (head.currentScene !== base.currentScene && update.current_scene !== base.currentScene && update.current_scene !== head.currentScene) {
      throw new Error(`并行审核卡对当前场景给出了不同结果：“${head.currentScene}”与“${update.current_scene}”，请重新审核`);
    }
    if (update.continuation !== undefined && JSON.stringify(base.continuation) !== JSON.stringify(head.continuation)) throw new Error("接续状态已被另一轮更新，请重新读取后核对，不能覆盖新的待选择事项");
    effectiveScene = update.current_scene === base.currentScene ? head.currentScene : update.current_scene;
    const baseThreads = new Set(base.openThreads);
    const desiredThreads = new Set(update.open_threads ?? base.openThreads);
    threadBase = base;
    const removedThreads = new Set([...baseThreads].filter((thread) => !desiredThreads.has(thread)));
    effectiveThreads = [...new Set([...head.openThreads.filter((thread) => !removedThreads.has(thread)), ...(update.open_threads ?? base.openThreads).filter((thread) => !baseThreads.has(thread))])];
    const rebaseStateIdentity = (state: { subjectId?: string; subject_id?: string; subject?: string; field: string }, entries: WorldEntry[]) => {
      const subjectId = state.subjectId ?? state.subject_id ?? entries.find((entry) => [entry.title, ...(entry.aliases ?? [])].some((name) => name.normalize("NFKC").trim().toLocaleLowerCase() === state.subject?.normalize("NFKC").trim().toLocaleLowerCase()))?.id;
      return stateIdentity({ ...state, subjectId });
    };
    const latestStates = (events: StateEvent[], entries: WorldEntry[]) => {
      const latest = new Map<string, StateEvent>();
      for (const event of events) latest.set(rebaseStateIdentity(event, entries), event);
      return latest;
    };
    const baseStates = latestStates(base.stateEvents, base.entries);
    const headStates = latestStates(head.stateEvents, head.entries);
    effectiveChanges = effectiveChanges.map((change) => {
      if (change.conflict_kind === "correction") {
        const targetId = change.target_id ?? base.entries.find((entry) => entry.title === change.target_title || entry.title === change.title)?.id;
        const before = base.entries.find((entry) => entry.id === targetId);
        const after = head.entries.find((entry) => entry.id === targetId);
        if (before && after && JSON.stringify(before) !== JSON.stringify(after)) throw new Error(`“${change.title}”在审核期间已被修改，设定修正需要重新审核`);
      }
      const states = (change.state_changes ?? []).filter((state) => {
        if (change.certainty !== "confirmed") return true;
        const stateKey = rebaseStateIdentity(state, base.entries);
        const before = baseStates.get(stateKey)?.to;
        const current = headStates.get(stateKey)?.to;
        if (before === current) return true;
        if (state.to === current) return false;
        if (state.from === current) return true;
        throw new Error(`${state.subject}的${state.field}在并行写入中已从“${before ?? "未记录"}”变为“${current ?? "未记录"}”，本卡不能安全自动重放`);
      });
      return { ...change, state_changes: states };
    });
    rebased = true;
  }
  const now = new Date().toISOString();
  const worlds = [...library.worlds];
  const parent = activeCheckpoint(world)!;
  const threadNotes = mergeThreadNotes(parent, effectiveThreads, update.thread_notes, world, threadBase);
  let entries = copyEntries(world.entries);
  const stateEvents = copyEvents(world.stateEvents ?? []);
  let chapterGuidance = copyChapter(world.chapterGuidance);
  if (update.chapter_guidance) {
    validateChapterProposal(world,update.chapter_guidance,effectiveThreads);
    const previous=world.chapterGuidance;
    chapterGuidance=copyChapter({ ...update.chapter_guidance,
      id: update.chapter_guidance.start_new_chapter || !previous ? makeId("chapter") : previous.id,
      revisionId:makeId("chapter-revision"), previousRevisionId:previous?.revisionId ?? null,
      version:(previous?.version ?? 0)+1, sourceSessionId:sessionId, sourceBranchId:world.activeBranchId!, createdAt:now,
    });
  }

  for (const rawChange of effectiveChanges) {
    const prepared = prepareMatchedChange({ ...world, entries, stateEvents }, rawChange);
    const preparedMatch = matchEntity({ ...world, entries }, prepared);
    const normalized = normalizeExtractedChange(prepared, preparedMatch.target);
    const tierAudit = auditMemoryTier(normalized, preparedMatch.target, prepared.tier ?? "auto");
    const change = { ...normalized, tier: tierAudit.applied };
    const relations = inferChangeRelations({ ...world, entries }, change);
    const match = matchEntity({ ...world, entries }, change);
    if (change.rule_control) {
      if (change.type !== "规则" || options.recordKind !== "rules") throw new Error("规则生命周期仅由 save_world_rules 修改");
      validateRuleControl({ ...world, entries }, match.target, change.rule_control);
    }
    if (match.ambiguous) throw new Error(`“${change.title}”存在多个匹配，请指定 target_id 后重新审核`);
    if ((change.target_id || change.action === "update") && !match.target) throw new Error(`“${change.title}”的更新目标不存在，请重新审核`);
    if (change.conflict_kind === "branch_divergence") throw new Error("世界线分歧不能写入当前分支，请先创建或切换分支");
    if (change.conflict_kind === "correction" && (!change.evidence || !match.target)) throw new Error("设定修正必须有原文证据和明确的已有目标");
    if (change.conflict_kind === "contradiction" || (change.action === "conflict" && !change.conflict_kind)) throw new Error("未解决的矛盾不能作为事实写入，请明确是说法并存还是有证据的修正");
    for (const condition of [...(change.read_conditions?.all ?? []), ...(change.read_conditions?.any ?? []), ...(change.read_conditions?.exclude ?? [])]) {
      if (["entity", "state", "present"].includes(condition.kind) && !entries.some((entry) => entry.id === condition.value)) throw new Error("读取条件中的实体 ID 不存在，请读取已有实体后重新出卡");
      if (condition.kind === "state" && (!condition.field || condition.equals === undefined)) throw new Error("状态条件需要字段及精确值");
    }
    const targetIndex = entries.findIndex((entry) => entry.id === match.target?.id);
    const newEntryId = targetIndex < 0 ? makeId("entry") : undefined;
    const stateSubjectNames = new Map<string, WorldEntry>();
    for (const entry of entries) for (const name of [entry.title, ...(entry.aliases ?? [])]) stateSubjectNames.set(name.normalize("NFKC").trim().toLocaleLowerCase(), entry);
    const certainty = change.certainty ?? "confirmed";
    const certaintyLabel = { confirmed: "已确认", claim: "角色声称", inference: "推测", disputed: "争议" }[certainty];
    const factScope = [
      change.known_by?.length ? `知情者：${change.known_by.join("、")}` : "",
      change.applies_to?.length ? `适用范围：${change.applies_to.join("、")}` : "",
    ].filter(Boolean).join("；");
    const facts = change.facts.map((fact) => `- 【${certaintyLabel}】${fact}${factScope ? `（${factScope}）` : ""}`).join("\n") || "- 本轮没有可写入的原子事实。";
    const secret = change.visibility === "gm_only";
    const secretFacts: SecretFact[] = secret ? change.facts.map((fact) => ({
      id: makeId("secret"), text: fact, knownBy: [...change.known_by], certainty,
      sourceEvidence: change.evidence, createdAt: now, sourceSessionId: sessionId, sourceName: update.source_name,
    })) : [];
    const atomicFacts: AtomicFact[] = secret ? [] : change.facts.map((text) => ({
      id: makeId("fact"), text, certainty,
      // Existing core identity must not promote an unrelated appended claim.
      tier: automaticMemoryTier({ ...change, facts: [text], tier: "auto" }).applied,
      memoryKind: change.memory_kind, knownBy: [...change.known_by], appliesTo: [...change.applies_to],
      relatedEntityIds: [...relations.related_entity_ids], sourceEvidence: change.evidence,
      sourceSessionId: sessionId, sourceName: update.source_name, createdAt: now,
      ...(change.conflict_kind === "correction" ? { correction: true } : {}),
      ledgerBacked: certainty === "confirmed" && change.state_changes.length > 0,
    }));
    for (const state of change.state_changes ?? []) {
      if (certainty !== "confirmed") continue;
      const namedEntry = state.subject_id ? entries.find((entry) => entry.id === state.subject_id) : stateSubjectNames.get(state.subject.normalize("NFKC").trim().toLocaleLowerCase());
      const isNewEntityState = !namedEntry && newEntryId && [change.title, ...(change.aliases ?? [])].some((name) => name.normalize("NFKC").trim().toLocaleLowerCase() === state.subject.normalize("NFKC").trim().toLocaleLowerCase());
      const subjectId = namedEntry?.id ?? (isNewEntityState ? newEntryId : state.subject_id);
      const subject = namedEntry?.title ?? (isNewEntityState ? change.title : state.subject);
      const identity = stateIdentity({ subjectId, subject, field: state.field });
      const previous = [...stateEvents].reverse().find((event) => stateIdentity(event) === identity);
      if (state.from && previous && previous.to !== state.from && change.conflict_kind !== "correction") {
        throw new Error(`${state.subject}的${state.field}现状是“${previous.to}”，与提议的起点“${state.from}”不一致，请重新审核`);
      }
      stateEvents.push({
        id: makeId("state"), subjectId, subject, field: state.field,
        from: previous?.to ?? state.from ?? "未记录", to: state.to,
        evidence: state.evidence, sourceName: update.source_name,
        sessionId, createdAt: now,
        visibility: secret ? "gm_only" : "public", knownBy: secret ? [...change.known_by] : [],
      });
    }
    if (targetIndex >= 0) {
      const current = entries[targetIndex];
      const content = secret ? current.content : `${current.content}\n\n【${change.conflict_kind === "correction" ? "设定修正：下列事实修正对应旧说法，旧文仅作历史；" : ""}${update.session_title}｜原文证据：${change.evidence || "未附摘录"}】\n${facts}`;
      const validFacts = hasCurrentFacts(current);
      entries[targetIndex] = {
        ...current,
        memoryArchive: undefined,
        readConditions: change.read_conditions ?? current.readConditions,
        aliases: secret ? current.aliases : uniqueStrings([...(current.aliases ?? []), ...(change.aliases ?? [])]),
        subtitle: secret ? current.subtitle : change.subtitle || current.subtitle,
        content,
        atomicFacts: [...(current.atomicFacts ?? []), ...atomicFacts],
        activeFactsStart: validFacts ? current.activeFactsStart : current.atomicFacts?.length ?? 0,
        legacyContentLength: validFacts ? current.legacyContentLength : current.content.length,
        factsUpdatedAt: now, factsContentLength: content.length,
        secretFacts: secretFacts.length ? [...(current.secretFacts ?? []), ...secretFacts] : current.secretFacts,
        tier: change.tier,
        memoryKind: secret ? current.memoryKind : change.memory_kind,
        certainty: secret ? current.certainty : current.certainty ?? certainty,
        knownBy: secret ? current.knownBy : uniqueStrings([...(current.knownBy ?? []), ...change.known_by]),
        appliesTo: secret ? current.appliesTo : uniqueStrings([...(current.appliesTo ?? []), ...change.applies_to]),
        sourceEvidence: secret ? current.sourceEvidence : change.evidence || current.sourceEvidence,
        tags: secret ? current.tags : uniqueStrings([...current.tags, ...relations.tags]).slice(0, 24),
        relatedEntityIds: secret ? current.relatedEntityIds : uniqueStrings([...(current.relatedEntityIds ?? []), ...relations.related_entity_ids]).slice(0, 12),
        updatedAt: now,
      };
    } else {
      entries.unshift({
        id: newEntryId!,
        readConditions: change.read_conditions,
        aliases: uniqueStrings(change.aliases),
        type: change.type,
        title: change.title,
        subtitle: change.subtitle,
        content: secret ? "" : `${facts}\n原文证据：${change.evidence || "未附摘录"}`,
        atomicFacts: atomicFacts.length ? atomicFacts : undefined,
        activeFactsStart: 0, legacyContentLength: 0,
        factsUpdatedAt: now, factsContentLength: secret ? 0 : `${facts}\n原文证据：${change.evidence || "未附摘录"}`.length,
        visibility: secret ? "gm_only" : "public",
        secretFacts: secretFacts.length ? secretFacts : undefined,
        tags: uniqueStrings(["剧情整理", ...relations.tags]),
        relatedEntityIds: relations.related_entity_ids,
        triggers: [change.title],
        priority: 55,
        mode: "keyword",
        pinned: false,
        tier: change.tier,
        memoryKind: change.memory_kind,
        certainty,
        knownBy: change.known_by ?? [],
        appliesTo: change.applies_to ?? [],
        sourceEvidence: change.evidence,
        createdAt: now,
        updatedAt: now,
      });
    }
    if (change.type === "规则") {
      const rule = entries.find((entry) => entry.id === (match.target?.id ?? newEntryId))!;
      if (change.rule_control?.operation === "replace") {
        rule.content = secret ? "" : facts;
        rule.atomicFacts = atomicFacts; rule.secretFacts = secretFacts;
        rule.activeFactsStart = 0; rule.legacyContentLength = 0;
        rule.factsContentLength = rule.content.length; rule.factsUpdatedAt = now;
        rule.certainty = certainty; rule.appliesTo = [...change.applies_to]; rule.knownBy = [...change.known_by];
      }
      rule.ruleControl = options.recordKind === "rules" ? makeRuleControl(change.rule_control ?? {}, match.target?.ruleControl, parent, sessionId) : structuredClone(match.target?.ruleControl);
    }
  }

  // Resolve links after the entire batch exists, regardless of card order.
  for (const change of effectiveChanges) {
    if (change.visibility === "gm_only") continue;
    const entry = entries.find((item) => item.id === change.target_id || item.title === change.title);
    if (!entry) continue;
    const relations = inferChangeRelations({ ...world, entries }, { ...change, target_id: entry.id });
    entry.tags = uniqueStrings([...entry.tags, ...relations.tags]).slice(0, 24);
    entry.relatedEntityIds = uniqueStrings([...(entry.relatedEntityIds ?? []), ...relations.related_entity_ids]).slice(0, 12);
  }

  const session: SessionRecord = {
    ...(update.story_events?.length ? { storyEvents: structuredClone(update.story_events) } : {}),
    ...(options.recordKind ? { recordKind: options.recordKind } : {}),
    id: sessionId,
    worldId: update.world_id,
    title: update.session_title,
    sourceName: update.source_name,
    rawText: update.raw_text,
    summary: update.session_summary,
    currentScene: effectiveScene,
    openThreads: effectiveThreads,
    changeCount: update.changes.length,
    branchId: world.activeBranchId,
    mutationDigest: options.mutationDigest,
    createdAt: now,
  };
  const checkpoint: Checkpoint = {
    continuation: update.continuation !== undefined ? checkContinuation(update.continuation, update.raw_text)
      : effectiveScene === parent.currentScene && !update.chapter_guidance?.start_new_chapter ? structuredClone(parent.continuation) : undefined,
    protagonistId: world.protagonistId ?? null,
    id: makeId("checkpoint"), parentId: parent.id, sessionId, chapterGuidance:copyChapter(chapterGuidance),
    sceneEpoch: effectiveScene === parent.currentScene ? parent.sceneEpoch ?? parent.id : makeId("scene"),
    sessionIds: [...parent.sessionIds, sessionId],
    entries: copyEntries(entries), stateEvents: copyEvents(stateEvents),
    agendas: copyAgendas(world.agendas ?? []), offscreenEvents: copyOffscreenEvents(world.offscreenEvents ?? []), clock: world.clock ? { ...world.clock } : undefined,
    currentScene: effectiveScene, openThreads: [...effectiveThreads], threadNotes, createdAt: now,
  };
  if (options.recordKind !== "rules") entries = maintainMemories({ ...world, entries, stateEvents }, checkpoint, [session, ...library.sessions], !!update.chapter_guidance?.start_new_chapter);
  checkpoint.entries = copyEntries(entries);
  const branches = world.branches!.map((branch) => branch.id !== world.activeBranchId ? branch : ({
    ...branch, headId: checkpoint.id,
    checkpoints: [...branch.checkpoints, checkpoint].slice(-40),
    updatedAt: now,
  }));
  const statesApplied = stateEvents.slice(world.stateEvents?.length ?? 0).map((state) => state.id);
  const changesApplied = effectiveChanges.map((change) => change.target_id ?? entries.find((entry) => entry.title === change.title)?.id ?? change.title);
  const audit: MutationAudit = {
    mutationId: update.mutation_id, kind: "story", baseRevision: options.currentRevision ?? -1, resultRevision: (options.currentRevision ?? -2) + 1,
    baseCheckpoint: parent.id, resultCheckpoint: checkpoint.id, branchId: world.activeBranchId!,
    changesApplied, statesApplied, createdAt: now,
  };
  worlds[worldIndex] = { ...world, chapterGuidance, chapterGuidanceHistory: update.chapter_guidance && chapterGuidance ? [...(world.chapterGuidanceHistory ?? []), copyChapter(chapterGuidance)!] : world.chapterGuidanceHistory, entries, stateEvents, branches, mutationLog: [...(world.mutationLog ?? []), audit] };
  if (branches.find((branch) => branch.id === world.activeBranchId)?.headId !== checkpoint.id ||
    checkpoint.currentScene !== effectiveScene || checkpoint.sessionIds.at(-1) !== session.id ||
    JSON.stringify(checkpoint.entries) !== JSON.stringify(entries) || JSON.stringify(checkpoint.stateEvents) !== JSON.stringify(stateEvents) ||
    statesApplied.length !== effectiveChanges.reduce((count, change) => count + (change.certainty === "confirmed" && change.conflict_kind !== "claims" ? change.state_changes?.length ?? 0 : 0), 0)) {
    throw new Error("事务完整性校验失败；剧情、实体或状态未全部进入新存档，已停止写入");
  }
  return {
    library: { ...library, worlds, sessions: [session, ...library.sessions] },
    alreadyCommitted: false,
    changeCount: effectiveChanges.length,
    rebased,
  };
}

export type SearchResult = { id: string; title: string; url: string; score?: number; matched_terms?: string[]; snippet?: string; kind?: string; world_id?: string };
export type FetchedItem = { id: string; title: string; text: string; url: string; metadata: Record<string, unknown> };

export function searchLibrary(library: LibraryData, query: string, baseUrl: string, sessionsOnly = false): SearchResult[] {
  const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase().replace(/[\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim();
  const phrase = normalize(query);
  const terms = [...new Set(phrase.split(" ").filter((term) => term.length > 1))];
  const score = (text: string, title = "") => {
    const haystack = normalize(text);
    const normalizedTitle = normalize(title);
    if (!phrase) return { value: 1, matched: [] as string[] };
    const matched = terms.filter((term) => haystack.includes(term));
    if (!matched.length && !haystack.includes(phrase)) return { value: 0, matched };
    const coverage = terms.length ? matched.length / terms.length : 0;
    const value = (haystack.includes(phrase) ? 12 : 0) + matched.length * 3 + coverage * 6 + matched.filter((term) => normalizedTitle.includes(term)).length * 4;
    return { value, matched };
  };
  const snippet = (text: string, matched: string[]) => {
    const lower = text.toLocaleLowerCase();
    const positions = matched.map((term) => lower.indexOf(term.toLocaleLowerCase())).filter((position) => position >= 0);
    const start = Math.max(0, (positions.length ? Math.min(...positions) : 0) - 60);
    const result = text.slice(start, start + 220).replace(/\s+/g, " ").trim();
    return `${start ? "…" : ""}${result}${start + 220 < text.length ? "…" : ""}`;
  };
  const results: SearchResult[] = [];
  const push = (result: Omit<SearchResult, "score" | "matched_terms" | "snippet">, text: string) => {
    const ranked = score(text, result.title);
    if (!ranked.value) return;
    results.push({ ...result, score: Number(ranked.value.toFixed(2)), matched_terms: ranked.matched, snippet: snippet(text, ranked.matched) });
  };
  for (const world of library.worlds) {
    if (!sessionsOnly) {
      push({ id: `world:${world.id}`, title: `${world.name}（世界）`, url: `${baseUrl}/?world=${encodeURIComponent(world.id)}`, kind: "world", world_id: world.id }, `${world.name} ${world.genre} ${world.premise} ${currentState(world).map((state) => `${state.subject} ${state.field} ${state.to}`).join(" ")}`);
      const chapter=activeCheckpoint(ensureWorldBranches(world,library.sessions))?.chapterGuidance;
      if(chapter) push({id:`chapter:${world.id}:current`,title:`[GM章节设计] ${chapter.title}`,url:`${baseUrl}/?world=${encodeURIComponent(world.id)}`,kind:"planning",world_id:world.id},`${chapter.title} ${chapter.conflict} ${chapter.foreshadowing.join(" ")} ${chapter.reason}`);
      for (const entry of world.entries) {
        push({ id: `entry:${world.id}:${entry.id}`, title: `${entry.visibility === "gm_only" ? "[GM暗档] " : ""}[${entry.type}] ${entry.title}`, url: `${baseUrl}/?world=${encodeURIComponent(world.id)}#${encodeURIComponent(entry.id)}`, kind: "entry", world_id: world.id }, `${entry.title} ${(entry.aliases ?? []).join(" ")} ${entry.subtitle} ${entry.content} ${entry.tags.join(" ")} ${(entry.relatedEntityIds ?? []).map((id) => world.entries.find((candidate) => candidate.id === id)?.title ?? "").join(" ")} ${entry.sourceEvidence ?? ""} ${(entry.secretFacts ?? []).map((fact) => fact.text).join(" ")}`);
      }
      for (const state of currentState(world)) push({ id: `state:${world.id}:${state.id}`, title: `[状态] ${state.subject} · ${state.field}`, url: `${baseUrl}/?world=${encodeURIComponent(world.id)}#${encodeURIComponent(state.id)}`, kind: "state", world_id: world.id }, `${state.subject} ${state.field} ${state.from} ${state.to} ${state.evidence}`);
    }
    const visible = activeCheckpoint(world)?.sessionIds;
    for (const session of library.sessions.filter((item) => item.worldId === world.id && (!visible || visible.includes(item.id)))) {
      push({ id: `session:${world.id}:${session.id}`, title: `[剧情] ${session.title}`, url: `${baseUrl}/?world=${encodeURIComponent(world.id)}#${encodeURIComponent(session.id)}`, kind: "session", world_id: world.id }, `${session.title} ${session.sourceName} ${session.summary} ${session.currentScene} ${(session.openThreads ?? []).join(" ")} ${session.rawText}`);
    }
  }
  return results.sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 20);
}

export function fetchLibraryItem(library: LibraryData, id: string, baseUrl: string, maxChars = 16000, offsetChars = 0): FetchedItem | null {
  const [kind, worldId, itemId] = id.split(":");
  const world = library.worlds.find((item) => item.id === worldId);
  if (!world) return null;
  const finish = (item: FetchedItem): FetchedItem => {
    const start = Math.min(offsetChars, item.text.length);
    const end = Math.min(start + maxChars, item.text.length);
    return { ...item, text: item.text.slice(start, end), metadata: { ...item.metadata, truncated: end < item.text.length, full_char_count: item.text.length, start_char: start, next_offset: end < item.text.length ? end : null } };
  };
  if (kind === "world") {
    const visible = activeCheckpoint(world)?.sessionIds;
    const latest = library.sessions.filter((session) => session.worldId === world.id && (!visible || visible.includes(session.id))).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    return finish({
      id,
      title: world.name,
      text: [`世界：${world.name}`, savePolicyBrief(world), "接续剧情先resume_world；本概况不能替代权威HEAD续玩包。", `世界线：${world.branches?.find((branch) => branch.id === world.activeBranchId)?.name ?? "主线"}`, `题材：${world.genre}`, `前提：${world.premise}`, `记忆条目：${world.entries.length}`, latest ? `最近剧情：${latest.summary}` : "最近剧情：暂无", ...currentState(world).map((state) => `当前${state.subject}的${state.field}：${state.to}`)].join("\n"),
      url: `${baseUrl}/?world=${encodeURIComponent(world.id)}`,
      metadata: { kind: "world", world_id: world.id, active: library.activeWorldId === world.id, save_policy:effectiveSavePolicy(world), resume_call:{tool:"resume_world",arguments:{world_id:world.id}} },
    });
  }
  if (kind === "chapter") {
    const ready=ensureWorldBranches(world,library.sessions), current=activeCheckpoint(ready)?.chapterGuidance;
    if (!current) return null;
    const history=new Map((ready.chapterGuidanceHistory ?? []).map((chapter)=>[chapter.revisionId,chapter]));
    const visible=new Set<string>(); let cursor:ChapterGuidance|undefined=current;
    while(cursor&&!visible.has(cursor.revisionId)){ visible.add(cursor.revisionId); cursor=cursor.previousRevisionId?history.get(cursor.previousRevisionId):undefined; }
    const chapter=itemId==="current"?current:visible.has(itemId)?history.get(itemId):undefined;
    if (!chapter) return null;
    return finish({id,title:`[GM章节设计] ${chapter.title}`,text:`章节设计与计划，尚未发生；不代替 HEAD、状态或玩家决定，不保证结果。\n${JSON.stringify(chapter,null,2)}`,url:`${baseUrl}/?world=${encodeURIComponent(world.id)}`,metadata:{kind:"planning",visibility:"gm_only",world_id:world.id,version:chapter.version,revision_id:chapter.revisionId,source_session_id:chapter.sourceSessionId,historical:chapter.revisionId!==current.revisionId,previous_revision_ref:chapter.previousRevisionId?`chapter:${world.id}:${chapter.previousRevisionId}`:null}});
  }
  if (kind === "entry") {
    const entry = world.entries.find((item) => item.id === itemId);
    if (!entry) return null;
    return finish({
      id,
      title: entry.title,
      text: [`[${entry.type}] ${entry.title}`, entry.visibility === "gm_only" ? "【GM暗档】整条记忆只供 GM 判断，玩家和未知情 NPC 不得直接获知。" : "", `优先级：${effectiveMemoryTier(entry)}（系统复核）`, `确定程度：${effectiveCertainty(entry)}（逐条事实以正文标记为准）`, `记忆性质：${entry.memoryKind ?? "fixed"}`, entry.appliesTo?.length ? `适用范围：${entry.appliesTo.join("、")}` : "适用范围：全局", entry.knownBy?.length ? `知情者：${entry.knownBy.join("、")}` : "", entry.subtitle, entry.content, entry.sourceEvidence ? `来源证据：${entry.sourceEvidence}` : "", entry.secretFacts?.length ? `【GM暗档事实】\n${entry.secretFacts.map((fact) => `- ${fact.text}（知情者：${fact.knownBy.join("、") || "暂无"}；${fact.certainty}；证据：${fact.sourceEvidence || "未附摘录"}）`).join("\n")}` : "", entry.tags.length ? `标签：${entry.tags.join("、")}` : "", entry.relatedEntityIds?.length ? `关联实体：${entry.relatedEntityIds.map((relatedId) => world.entries.find((candidate) => candidate.id === relatedId)?.title ?? relatedId).join("、")}` : ""].filter(Boolean).join("\n"),
      url: `${baseUrl}/?world=${encodeURIComponent(world.id)}#${encodeURIComponent(entry.id)}`,
      metadata: {
        kind: "entry",
        world_id: world.id,
        branch_id: world.activeBranchId,
        entry_type: entry.type,
        certainty: effectiveCertainty(entry),
        tier: effectiveMemoryTier(entry),
        visibility: entry.visibility ?? "public",
        updated_at: entry.updatedAt,
      },
    });
  }
  if (kind === "state") {
    const state = (world.stateEvents ?? []).find((item) => item.id === itemId);
    if (!state) return null;
    return finish({ id, title: `${state.subject} · ${state.field}`, text: [`实体：${state.subject}`, state.subjectId ? `实体 ID：${state.subjectId}` : "", `字段：${state.field}`, `变化：${state.from} → ${state.to}`, `证据：${state.evidence}`, `来源：${state.sourceName}`].filter(Boolean).join("\n"), url: `${baseUrl}/?world=${encodeURIComponent(world.id)}#${encodeURIComponent(state.id)}`, metadata: { kind: "state", world_id: world.id, subject_id: state.subjectId, session_id: state.sessionId, created_at: state.createdAt } });
  }
  if (kind === "session") {
    const visible = activeCheckpoint(world)?.sessionIds;
    const session = library.sessions.find((item) => item.worldId === world.id && item.id === itemId && (!visible || visible.includes(item.id)));
    if (!session) return null;
    return finish({
      id,
      title: session.title,
      text: [`剧情：${session.title}`, `摘要：${session.summary}`, `当前场景：${session.currentScene}`, session.openThreads?.length ? `未解决线索：\n${session.openThreads.map((item) => `- ${item}`).join("\n")}` : "", `原始文本：\n${session.rawText}`].filter(Boolean).join("\n\n"),
      url: `${baseUrl}/?world=${encodeURIComponent(world.id)}#${encodeURIComponent(session.id)}`,
      metadata: { kind: "session", world_id: world.id, created_at: session.createdAt, source_name: session.sourceName,
        historical_name_resolution: world.entries.flatMap((entry) => (entry.aliases ?? []).filter((alias) => session.rawText.includes(alias)).map((alias) => ({ name_in_source: alias, entity_ref: `entry:${world.id}:${entry.id}`, current_canonical_title: entry.title }))).slice(0, 30) },
    });
  }
  return null;
}
