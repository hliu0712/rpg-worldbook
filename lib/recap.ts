import { activeCheckpoint, stateIdentity, type Checkpoint, type LibraryData, type StoryBranch, type World, type WorldEntry } from "./worldbook";

function head(branch: StoryBranch): Checkpoint | null {
  return branch.checkpoints.find((item) => item.id === branch.headId) ?? null;
}

function entryChanges(previous: WorldEntry[], current: WorldEntry[]) {
  const before = new Map(previous.map((entry) => [entry.id, entry]));
  const after = new Map(current.map((entry) => [entry.id, entry]));
  return {
    added: current.filter((entry) => !before.has(entry.id)).map((entry) => ({ id: entry.id, title: entry.title, hidden: entry.visibility === "gm_only" })),
    changed: current.filter((entry) => before.has(entry.id) && JSON.stringify(before.get(entry.id)) !== JSON.stringify(entry))
      .map((entry) => ({ id: entry.id, title: entry.title, hidden: entry.visibility === "gm_only" || !!entry.secretFacts?.length })),
    removed: previous.filter((entry) => !after.has(entry.id)).map((entry) => ({ id: entry.id, title: entry.title, hidden: entry.visibility === "gm_only" })),
  };
}

export function buildChapterRecap(library: LibraryData, worldId: string, limit = 6) {
  const world = library.worlds.find((item) => item.id === worldId);
  if (!world) throw new Error("找不到目标世界");
  const branch = world.branches?.find((item) => item.id === world.activeBranchId);
  const current = activeCheckpoint(world);
  const byId = new Map(branch?.checkpoints.map((item) => [item.id, item]) ?? []);
  const timeline: Array<{
    checkpoint_id: string; session_id: string | null; title: string; summary: string;
    created_at: string; source_name: string | null; entry_changes: ReturnType<typeof entryChanges>;
    state_changes: Array<{ id: string; subject: string; field: string; from: string; to: string; hidden: boolean }>;
    offscreen_events: Array<{ id: string; actor: string; description: string; hidden: boolean }>;
    scene: string; open_threads: string[];
  }> = [];
  let cursor = current;
  while (cursor && timeline.length < Math.max(1, Math.min(20, limit))) {
    const previous = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    const session = library.sessions.find((item) => item.id === cursor!.sessionId && item.worldId === world.id);
    if (previous || cursor.sessionId) {
      const beforeStates = new Set((previous?.stateEvents ?? []).map((item) => item.id));
      const beforeOffscreen = new Set((previous?.offscreenEvents ?? []).map((item) => item.id));
      const states = (previous ? cursor.stateEvents.filter((item) => !beforeStates.has(item.id)) : []).map((item) => ({
        id: item.id, subject: item.subject, field: item.field, from: item.from, to: item.to, hidden: item.visibility === "gm_only",
      }));
      const offscreen = (previous ? (cursor.offscreenEvents ?? []).filter((item) => !beforeOffscreen.has(item.id)) : []).map((item) => ({
        id: item.id, actor: item.actor, description: item.description, hidden: item.visibility === "gm_only",
      }));
      const entries = previous ? entryChanges(previous.entries, cursor.entries) : { added: [], changed: [], removed: [] };
      timeline.push({
        checkpoint_id: cursor.id, session_id: session?.id ?? null,
        title: session?.title ?? (offscreen.length ? "幕后时间推进" : "手动调整世界书"),
        summary: session?.summary ?? (offscreen.map((item) => item.description).join("；") || "记忆或存档状态已调整"),
        created_at: cursor.createdAt, source_name: session?.sourceName ?? null,
        entry_changes: entries, state_changes: states, offscreen_events: offscreen,
        scene: cursor.currentScene, open_threads: [...cursor.openThreads],
      });
    }
    cursor = previous ?? null;
  }
  if (!timeline.length) for (const session of library.sessions.filter((item) => item.worldId === world.id && (!current || current.sessionIds.includes(item.id))).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, Math.max(1, Math.min(20, limit)))) {
    timeline.push({ checkpoint_id: "", session_id: session.id, title: session.title, summary: session.summary,
      created_at: session.createdAt, source_name: session.sourceName,
      entry_changes: { added: [], changed: [], removed: [] }, state_changes: [], offscreen_events: [],
      scene: session.currentScene, open_threads: session.openThreads });
  }
  return {
    world_id: world.id, world_name: world.name, branch_id: branch?.id ?? null, branch_name: branch?.name ?? "主线",
    current_scene: current?.currentScene ?? "", open_threads: current?.openThreads ?? [],
    clock: world.clock ?? null, timeline,
    source_note: "每项的 session_id 对应原始剧情记录；手动调整和幕后推进对应存档点，没有虚构的剧情原文。",
  };
}

export function compareWorldBranches(world: World, leftId: string, rightId: string) {
  const left = world.branches?.find((item) => item.id === leftId);
  const right = world.branches?.find((item) => item.id === rightId);
  if (!left || !right) throw new Error("找不到要比较的世界线");
  const a = head(left), b = head(right);
  if (!a || !b) throw new Error("世界线缺少当前存档点");
  let shared = 0;
  while (shared < a.sessionIds.length && shared < b.sessionIds.length && a.sessionIds[shared] === b.sessionIds[shared]) shared++;
  const aEntries = entryChanges(b.entries, a.entries);
  const bEntries = entryChanges(a.entries, b.entries);
  const states = (checkpoint: Checkpoint) => {
    const result = new Map<string, { subject: string; field: string; value: string; hidden: boolean }>();
    for (const item of checkpoint.stateEvents) result.set(stateIdentity(item), {
      subject: item.subject, field: item.field, value: item.to, hidden: item.visibility === "gm_only",
    });
    return result;
  };
  const leftStates = states(a), rightStates = states(b);
  const stateDifferences = [...new Set([...leftStates.keys(), ...rightStates.keys()])]
    .filter((key) => leftStates.get(key)?.value !== rightStates.get(key)?.value)
    .map((key) => ({
      subject: leftStates.get(key)?.subject ?? rightStates.get(key)!.subject,
      field: leftStates.get(key)?.field ?? rightStates.get(key)!.field,
      left: leftStates.get(key)?.value ?? "未记录", right: rightStates.get(key)?.value ?? "未记录",
      hidden: leftStates.get(key)?.hidden || rightStates.get(key)?.hidden || false,
    }));
  const agenda = (checkpoint: Checkpoint) => new Map((checkpoint.agendas ?? []).map((item) => [item.id, item]));
  const aAgendas = agenda(a), bAgendas = agenda(b);
  const agendaDifferences = [...new Set([...aAgendas.keys(), ...bAgendas.keys()])]
    .filter((id) => aAgendas.get(id)?.progress !== bAgendas.get(id)?.progress || aAgendas.get(id)?.status !== bAgendas.get(id)?.status)
    .map((id) => ({
      actor: aAgendas.get(id)?.actor ?? bAgendas.get(id)!.actor,
      objective: aAgendas.get(id)?.objective ?? bAgendas.get(id)!.objective,
      left: aAgendas.get(id) ? aAgendas.get(id)!.progress + "/6 · " + aAgendas.get(id)!.status : "无",
      right: bAgendas.get(id) ? bAgendas.get(id)!.progress + "/6 · " + bAgendas.get(id)!.status : "无",
    }));
  return {
    world_id: world.id,
    left: { branch_id: left.id, name: left.name, checkpoint_id: a.id, scene: a.currentScene, open_threads: a.openThreads, clock: a.clock ?? null, entry_changes: aEntries, unique_session_ids: a.sessionIds.slice(shared) },
    right: { branch_id: right.id, name: right.name, checkpoint_id: b.id, scene: b.currentScene, open_threads: b.openThreads, clock: b.clock ?? null, entry_changes: bEntries, unique_session_ids: b.sessionIds.slice(shared) },
    shared_session_count: shared, last_shared_session_id: shared ? a.sessionIds[shared - 1] : null,
    first_left_session_id: a.sessionIds[shared] ?? null, first_right_session_id: b.sessionIds[shared] ?? null,
    state_differences: stateDifferences, agenda_differences: agendaDifferences,
    note: "分歧点按两线共同的原始剧情前缀判定；手动编辑或幕后推进也可能在两线共有剧情之后产生差异。",
  };
}
