import { activeCheckpoint, currentState, ensureWorldBranches, rewindStoryBranch, updateWorkingCheckpoint, type ExtractedChange, type World } from "./worldbook";
import { normalizeEntityRef } from "./entity-ref";

const key = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase().replace(/\s+/g, "");

export function matchEntity(world: World, change: ExtractedChange) {
  const names = [change.target_title, change.title].filter(Boolean).map(key);
  const targetId = change.target_id ? normalizeEntityRef(world, change.target_id) : undefined;
  const exact = world.entries.filter((entry) => entry.type === change.type && (
    targetId ? entry.id === targetId : [entry.title, ...(entry.aliases ?? [])].some((name) => names.includes(key(name)))
  ));
  const candidates = exact.length ? exact : world.entries.filter((entry) => entry.type === change.type && names.some((name) => name.length >= 2 && (key(entry.title).includes(name) || name.includes(key(entry.title)))));
  return { target: exact.length === 1 ? exact[0] : undefined, candidates, ambiguous: exact.length > 1 };
}

export function prepareMatchedChange(world: World, change: ExtractedChange): ExtractedChange {
  const match = matchEntity(world, change);
  const result = { ...change };
  result.state_changes = change.state_changes?.map((state) => {
    const byId = state.subject_id ? world.entries.find((entry) => entry.id === normalizeEntityRef(world, state.subject_id!)) : undefined;
    const subjects = byId ? [byId] : world.entries.filter((entry) => [entry.title, ...(entry.aliases ?? [])].some((name) => key(name) === key(state.subject)));
    return subjects.length === 1 ? { ...state, subject_id: subjects[0].id, subject: subjects[0].title } : { ...state };
  });
  if (match.target) {
    result.target_id = match.target.id;
    result.target_title = match.target.title;
    if (result.action === "new") result.action = "update";
  }
  if (result.conflict_kind === "claims") result.certainty = "disputed";
  if (result.conflict_kind === "state_transition" && result.state_changes?.length && result.certainty === "confirmed") {
    const states = currentState(world);
    const valid = result.state_changes.every((state) => {
      const previous = states.find((item) => key(item.subject) === key(state.subject) && key(item.field) === key(state.field));
      return !state.from || !previous || previous.to === state.from;
    });
    if (valid && match.target) result.action = "update";
  }
  return result;
}

export function undoMutation(world: World, mutationId: string, expectedHead: string): World {
  const ready = ensureWorldBranches(world);
  const head = activeCheckpoint(ready)!;
  if (head.id !== expectedHead) throw new Error("存档点已变化，请重新读取后再撤销");
  if (head.sessionId !== `session-${mutationId}`) throw new Error("只能撤销当前存档点对应的剧情写入；后续已有编辑时不能跳过它们");
  return rewindStoryBranch(ready);
}

export function mergeEntities(world: World, sourceId: string, targetId: string, expectedHead: string): World {
  const ready = ensureWorldBranches(world);
  sourceId = normalizeEntityRef(ready, sourceId);
  targetId = normalizeEntityRef(ready, targetId);
  if (activeCheckpoint(ready)?.id !== expectedHead) throw new Error("存档点已变化，请重新核对合并目标");
  const source = ready.entries.find((entry) => entry.id === sourceId);
  const target = ready.entries.find((entry) => entry.id === targetId);
  if (!source || !target || sourceId === targetId || source.type !== target.type) throw new Error("必须选择两个不同的同类型实体");
  const sourceNames = [source.title, ...(source.aliases ?? [])];
  if (ready.entries.some((entry) => entry.id !== sourceId && entry.id !== targetId && [entry.title, ...(entry.aliases ?? [])].some((name) => sourceNames.map(key).includes(key(name))))) throw new Error("来源称呼也属于其他实体，不能安全改写状态引用");
  const states = currentState(ready);
  for (const state of states.filter((item) => sourceNames.map(key).includes(key(item.subject)))) {
    const other = states.find((item) => key(item.subject) === key(target.title) && key(item.field) === key(state.field));
    if (other && other.to !== state.to) throw new Error(`两个实体的${state.field}冲突，先核对状态再合并`);
  }
  const aliases = [...new Set([...(target.aliases ?? []), ...(source.visibility === "gm_only" ? [] : sourceNames)])].filter((name) => key(name) !== key(target.title));
  const rename = (value: string) => sourceNames.map(key).includes(key(value)) ? target.title : value;
  const entries = ready.entries.filter((entry) => entry.id !== sourceId).map((entry) => {
    const base = entry.id === targetId ? {
      ...entry, aliases,
      content: source.visibility === "gm_only" ? entry.content : `${entry.content}\n\n【合并自：${source.title}；旧条目证据保留】\n${source.content}`,
      atomicFacts: [...(entry.atomicFacts ?? []), ...(source.visibility === "gm_only" ? [] : source.atomicFacts ?? [])],
      secretFacts: [...(entry.secretFacts ?? []), ...(source.secretFacts ?? []), ...(source.visibility === "gm_only" && source.content ? [{ id: `secret-merged-${source.id}`, text: source.content, knownBy: source.knownBy ?? [], certainty: source.certainty ?? "confirmed" as const, sourceEvidence: source.sourceEvidence ?? "", createdAt: source.createdAt }] : [])],
      triggers: [...new Set([...(entry.triggers ?? []), ...(source.visibility === "gm_only" ? [] : source.triggers), ...aliases])], updatedAt: new Date().toISOString(),
    } : entry;
    return { ...base,
      ...(entry.id === targetId ? { priority: Math.max(source.priority, target.priority), pinned: source.pinned || target.pinned, tier: source.tier === "high" || target.tier === "high" ? "high" as const : target.tier ?? source.tier } : {}),
      knownBy: [...new Set([...(base.knownBy ?? []), ...(entry.id === targetId && source.visibility !== "gm_only" ? source.knownBy ?? [] : [])].map(rename))],
      appliesTo: [...new Set([...(base.appliesTo ?? []), ...(entry.id === targetId ? source.appliesTo ?? [] : [])].map(rename))],
      atomicFacts: base.atomicFacts?.map((fact) => ({ ...fact, knownBy: fact.knownBy.map(rename), appliesTo: fact.appliesTo.map(rename), relatedEntityIds: [...new Set(fact.relatedEntityIds.map((id) => id === sourceId ? targetId : id))] })),
      relatedEntityIds: base.relatedEntityIds?.map((id) => id === sourceId ? targetId : id),
      readConditions: base.readConditions ? Object.fromEntries(Object.entries(base.readConditions).map(([kind, conditions]) => [kind, conditions.map((condition) => ["entity","state","present"].includes(condition.kind) && condition.value === sourceId ? { ...condition, value: targetId } : condition)])) : undefined,
    };
  });
  return updateWorkingCheckpoint({ ...ready, protagonistId: ready.protagonistId === sourceId ? targetId : ready.protagonistId, entries, stateEvents: (ready.stateEvents ?? []).map((state) => (state.subjectId ? state.subjectId === sourceId : sourceNames.map(key).includes(key(state.subject))) ? { ...state, subjectId: targetId, subject: target.title } : state) });
}

export function checkWorldHealth(world: World) {
  const issues: Array<{ code: string; entry_ids: string[]; message: string; state?: { id: string; subject: string; field: string; value: string; evidence: string; subject_id?: string }; candidates?: Array<{ id: string; title: string; type: string; match: string }>; candidate_count?: number }> = [];
  const names = new Map<string, string[]>();
  for (const entry of world.entries) {
    for (const name of new Set([entry.title, ...(entry.aliases ?? [])].map(key))) {
      const nameKey = `${entry.type}:${name}`;
      names.set(nameKey, [...(names.get(nameKey) ?? []), entry.id]);
    }
    if (!entry.sourceEvidence && !/原文证据：(?!(?:未附摘录|\s*$))\S/.test(entry.content)) issues.push({ code: "missing_evidence", entry_ids: [entry.id], message: `${entry.title}：缺少可追溯证据（旧记录也可能如此）` });
    if (entry.certainty === "inference" || entry.certainty === "disputed" || /【(?:推测|争议)】/.test(entry.content)) issues.push({ code: "uncertain", entry_ids: [entry.id], message: `${entry.title}：含推断或争议，请核对` });
  }
  for (const ids of names.values()) if (ids.length > 1) issues.push({ code: "duplicate_name", entry_ids: ids, message: "同类实体存在重名或别名重叠；可能重复，也可能是不同人物，请核对" });
  for (const state of currentState(world)) {
    const exact = world.entries.filter((entry) => state.subjectId ? entry.id === state.subjectId : [entry.title, ...(entry.aliases ?? [])].some((name) => key(name) === key(state.subject)));
    if (exact.length !== 1) {
      const candidates = exact.length ? exact : world.entries.filter((entry) => key(state.subject).length >= 2 && [entry.title, ...(entry.aliases ?? [])].some((name) => key(name).includes(key(state.subject)) || key(state.subject).includes(key(name))));
      issues.push({ code: exact.length > 1 ? "ambiguous_state" : "orphan_state", entry_ids: candidates.map((entry) => entry.id),
        state: { id: state.id, subject: state.subject, field: state.field, value: state.to, evidence: state.evidence, ...(state.subjectId ? { subject_id: state.subjectId } : {}) },
        candidate_count: candidates.length, candidates: [...candidates].sort((a, b) => Number(["事件", "规则", "任务"].includes(a.type)) - Number(["事件", "规则", "任务"].includes(b.type)) || a.title.length - b.title.length).slice(0, 8).map((entry) => ({ id: entry.id, title: entry.title, type: entry.type, match: exact.length ? "exact_name" : "partial_name" })),
        message: `${state.subject}的${state.field}：${exact.length > 1 ? "同名实体不唯一" : "缺少有效实体关联"}；候选仅供核对，不能凭子串匹配自动绑定。` });
    }
    if (!state.evidence) issues.push({ code: "state_evidence", entry_ids: [], message: `${state.subject}的${state.field}状态缺少证据` });
  }
  if(world.protagonistId) {
    const protagonist=world.entries.find(entry=>entry.id===world.protagonistId);
    if(!protagonist || protagonist.type!=="角色") issues.push({code:"invalid_protagonist",entry_ids:[world.protagonistId],message:"主角关联没有指向有效人物，请核对实体ID。"});
    else if(/尚未创建主角|未创建主角|尚未确定主角|未指定主角|尚未建立人物/.test(world.premise)) issues.push({code:"stale_world_overview",entry_ids:[protagonist.id],message:"主角已经登记，世界概况仍描述未创建主角，请核对后更新概况。"});
  }
  const head=activeCheckpoint(world);
  if(head) {
    const entriesById=new Map(head.entries.map(entry=>[entry.id,entry]));
    const entryIds=new Set(entriesById.keys());
    if(entryIds.size!==world.entries.length || world.entries.some(entry=>!entryIds.has(entry.id) || entriesById.get(entry.id)?.content!==entry.content || entriesById.get(entry.id)?.title!==entry.title)) issues.push({code:"head_entry_mismatch",entry_ids:[],message:"当前人物/设定目录与HEAD快照不一致，请重新接档核对。"});
    if(head.continuation?.pending_choice && /^(?:剧情结束|已经完结|全剧终)$/.test(head.currentScene.trim())) issues.push({code:"continuation_scene_mismatch",entry_ids:[],message:"已登记结束场景仍有待选择，请核对接续状态。"});
  }
  return { world_id: world.id, issue_count: issues.length, issues, limitations: "规则检查，不会自动修改记录；自然语言矛盾、时间线和未结构化关系仍需 AI 核对。" };
}
