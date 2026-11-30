import { currentState, effectiveMemoryTier, hasCurrentFacts, updateWorkingCheckpoint, type AtomicFact, type Checkpoint, type SessionRecord, type World, type WorldEntry } from "./worldbook";

const norm = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase();
const setKey = (values: string[]) => [...new Set(values.map(norm))].sort();

// Only equivalent facts share a read slot. All original facts and sources stay
// in the archive; certainty, knowledge and correction boundaries never merge.
export function factIdentity(fact: AtomicFact) {
  return JSON.stringify([norm(fact.text), fact.certainty, fact.memoryKind, fact.tier,
    setKey(fact.knownBy), setKey(fact.appliesTo), setKey(fact.relatedEntityIds), !!fact.correction, !!fact.ledgerBacked]);
}

export function groupEquivalentFacts(facts: AtomicFact[]) {
  const groups = new Map<string, AtomicFact[]>();
  for (const fact of facts) {
    const key = factIdentity(fact);
    const group = groups.get(key);
    if (group) group.push(fact); else groups.set(key, [fact]);
  }
  return [...groups.values()];
}

export type MemoryArchive = {
  version: 1; sourceUpdatedAt: string; archivedAt: string;
  completionStateId: string; summary: string; sourceFactIds: string[];
  sourceSessionIds: string[]; omittedFactCount: number; sourceRefsTruncated: boolean;
};

const terminal = new Set(["已完成", "已结束", "已解决", "已失败", "已取消", "completed", "resolved", "failed", "cancelled", "closed"]);
const statusFields = new Set(["状态", "任务状态", "事件状态", "status"]);

function completion(entry: WorldEntry, states: ReturnType<typeof currentState>) {
  const status = states.filter((state) => state.subjectId === entry.id && statusFields.has(norm(state.field)));
  // Conflicting status fields must be reviewed instead of picking one.
  return status.length && new Set(status.map((state) => norm(state.to))).size === 1 && status.every((state) => terminal.has(norm(state.to)) && state.visibility !== "gm_only" && !state.knownBy?.length && !!state.evidence)
    ? status.at(-1) : undefined;
}

function protectedReason(entry: WorldEntry, world: World, head: Checkpoint, referenced: Set<string>) {
  if (!["事件", "任务"].includes(entry.type)) return "人物、关系、规则与其他长期实体保留";
  if (entry.memoryRetention === "keep" || entry.pinned || entry.mode === "always" || effectiveMemoryTier(entry) === "high") return "核心或指定保留的记忆";
  if (entry.visibility === "gm_only" || entry.secretFacts?.length || entry.knownBy?.length || entry.appliesTo?.length) return "含秘密或知识/适用范围，保留原结构";
  if (!hasCurrentFacts(entry) || entry.legacyContentLength) return "旧正文或手动编辑，缺少完整事实来源";
  const facts = entry.atomicFacts!.slice(entry.activeFactsStart ?? 0);
  if (facts.some((fact) => fact.certainty !== "confirmed" || fact.tier === "high" || fact.correction || fact.memoryKind === "fixed" || fact.knownBy.length || fact.appliesTo.length)) return "包含长期事实、修正或不确定信息";
  if (facts.some((fact) => /承诺|约定|契约|誓言|伏笔|尚未|未解|待查|待办|盟约|血缘|师徒/.test(fact.text))) return "可能涉及长期承诺、关系或未解事项";
  const names = [entry.title, ...(entry.aliases ?? [])].map(norm).filter((name) => name.length >= 2);
  const context = norm([head.currentScene, ...head.openThreads, ...(head.chapterGuidance?.foreshadowing ?? [])].join(" "));
  if (names.some((name) => context.includes(name)) || head.threadNotes?.some((note) => note.related_entity_ids.includes(entry.id))) return "当前场景、未完线索或章节伏笔仍引用";
  if (referenced.has(entry.id)) return "仍被重要记忆或未完成任务引用";
  return null;
}

export function memoryMaintenanceView(world: World, head: Checkpoint) {
  const states = currentState(world);
  const bySubject = new Map<string, typeof states>();
  for (const state of states) if (state.subjectId) {
    const group = bySubject.get(state.subjectId) ?? []; group.push(state); bySubject.set(state.subjectId, group);
  }
  const endings = new Map(world.entries.map((entry) => [entry.id, completion(entry, bySubject.get(entry.id) ?? [])]));
  const referenced = new Set(world.entries.filter((entry) => entry.pinned || entry.mode === "always" || entry.type === "任务" && !endings.get(entry.id)).flatMap((entry) => entry.relatedEntityIds ?? []));
  const recent = new Set(head.sessionIds.slice(-6));
  const reason = (entry: WorldEntry) => protectedReason(entry, world, head, referenced) ??
    (bySubject.get(entry.id)?.some((state) => recent.has(state.sessionId)) ? "近期仍有状态变化" : null);
  const archiveFor = (entry: WorldEntry) => {
    const archive = entry.memoryArchive;
    return archive?.version === 1 && archive.sourceUpdatedAt === entry.updatedAt &&
      !reason(entry) && endings.get(entry.id)?.id === archive.completionStateId ? archive : undefined;
  };
  return { reason, archiveFor, endings };
}

// Bounded, extractive maintenance inside the existing story transaction. No
// extra model call, second write, inferred completion or destructive deletion.
export function maintainMemories(world: World, head: Checkpoint, sessions: SessionRecord[], chapterBoundary: boolean): WorldEntry[] {
  if (!chapterBoundary && head.sessionIds.length % 8 !== 0) return world.entries;
  const visible = new Set(head.sessionIds), recent = new Set(head.sessionIds.slice(-6));
  const sources = new Map(sessions.filter((session) => session.worldId === world.id && visible.has(session.id)).map((session) => [session.id, session]));
  const sourceTexts = new Map<string, string>();
  let sourceChars = 0;
  const sourceText = (id: string) => {
    if (sourceTexts.has(id)) return sourceTexts.get(id);
    const raw = sources.get(id)?.rawText;
    if (raw === undefined || sourceChars + raw.length > 1_000_000) return undefined;
    sourceChars += raw.length;
    const text = norm(raw); sourceTexts.set(id, text); return text;
  };
  const view = memoryMaintenanceView(world, head);
  let added = 0;
  return world.entries.map((entry) => {
    if (added >= 24 || view.archiveFor(entry) || view.reason(entry)) return entry;
    const ended = view.endings.get(entry.id);
    if (!ended || recent.has(ended.sessionId)) return entry;
    if (!sourceText(ended.sessionId)?.includes(norm(ended.evidence)) || !norm(ended.evidence).includes(norm(ended.to))) return entry;
    const facts = entry.atomicFacts!.slice(entry.activeFactsStart ?? 0);
    if (!facts.length || facts.length > 256 || facts.some((fact) => recent.has(fact.sourceSessionId) || !sourceText(fact.sourceSessionId)?.includes(norm(fact.text)))) return entry;
    const groups = groupEquivalentFacts(facts);
    const lines: string[] = []; const ids: string[] = []; const sourceIds = new Set<string>();
    let chars = 0;
    for (const group of groups) {
      const fact = group[0];
      if (chars + fact.text.length > 600) continue;
      lines.push(fact.text); chars += fact.text.length;
      ids.push(...group.map((item) => item.id)); group.forEach((item) => sourceIds.add(item.sourceSessionId));
    }
    if (!lines.length) return entry;
    added++;
    return { ...entry, memoryArchive: { version: 1, sourceUpdatedAt: entry.updatedAt, archivedAt: head.createdAt,
      completionStateId: ended.id, summary: `历史结果：${ended.to}。${lines.join("；")}`, sourceFactIds: ids.slice(0, 32),
      sourceSessionIds: [...sourceIds].slice(0, 16), sourceRefsTruncated: ids.length > 32 || sourceIds.size > 16,
      omittedFactCount: groups.length - lines.length } };
  });
}

export function restoreMemory(world: World, entryId: string) {
  if (!world.entries.some((entry) => entry.id === entryId)) throw new Error("当前世界线找不到此记忆");
  if (world.entries.some((entry) => entry.id === entryId && entry.memoryRetention === "keep" && !entry.memoryArchive)) return world;
  return updateWorkingCheckpoint({ ...world, entries: world.entries.map((entry) => entry.id === entryId
    ? { ...entry, memoryArchive: undefined, memoryRetention: "keep" as const } : entry) });
}

export function inspectMemoryMaintenance(world: World, head: Checkpoint, offset: number, limit: number) {
  const view = memoryMaintenanceView(world, head);
  const entries = world.entries.slice(offset, offset + limit);
  const items = entries.map((entry) => {
    const archive = view.archiveFor(entry);
    const groups = hasCurrentFacts(entry) ? groupEquivalentFacts(entry.atomicFacts!.slice(entry.activeFactsStart ?? 0)) : [];
    return { entry_id: entry.id, title: entry.title, visibility: entry.visibility ?? "public",
      status: archive ? "archived" : "active", reason: archive ? "明确结束且已离开最近六次存档；原文保留" : view.reason(entry) ?? "尚未达到整理条件",
      duplicate_fact_count: groups.reduce((count, group) => count + group.length - 1, 0),
      summary: archive?.summary ?? null, omitted_fact_count: archive?.omittedFactCount ?? 0,
      source_fact_ids: archive?.sourceFactIds ?? [], source_session_ids: archive?.sourceSessionIds ?? [],
      source_refs_truncated: archive?.sourceRefsTruncated ?? false,
      full_record_ref: `entry:${world.id}:${entry.id}` };
  });
  return { items, total: world.entries.length, next_offset: offset + limit < world.entries.length ? offset + limit : null,
    policy: "每 8 次有效剧情存档或新章节整理，单次最多归档 24 项；保留最近 6 次记录、核心设定和未完线索。摘要为原文摘录，完整原文和来源不删除；相同事实只合并读取位置。" };
}
