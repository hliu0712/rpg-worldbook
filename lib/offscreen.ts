import { activeCheckpoint, ensureWorldBranches, makeId, updateWorkingCheckpoint, type LibraryData, type OffscreenAgenda, type OffscreenEvent, type World } from "./worldbook";

export type AdvanceOutcome = {
  agenda_id: string; outcome: OffscreenEvent["outcome"]; progress_delta: number;
  description: string; causes: string[]; visibility: "public" | "gm_only"; known_by: string[];
};
export type WorldAdvance = {
  advance_id: string; world_id: string; branch_id?: string; expected_revision: number;
  base_checkpoint_id: string; ticks: number; unit: "scene" | "day" | "week" | "month";
  label: string; outcomes: AdvanceOutcome[]; source_session_id?: string;
};

export function createOffscreenAgenda(world: World, input: {
  actor: string; actorId?: string; objective: string; resources?: string[]; obstacles?: string[];
  visibility?: "public" | "gm_only"; knownBy?: string[];
}): World {
  const ready = ensureWorldBranches(world);
  const actor = input.actor.trim();
  const objective = input.objective.trim();
  if (!actor || !objective) throw new Error("幕后计划必须有行动者和目标");
  if ((ready.agendas ?? []).some((item) => item.status === "active" && item.actor === actor && item.objective === objective)) return ready;
  const now = new Date().toISOString();
  const agenda: OffscreenAgenda = {
    id: makeId("agenda"), actor, actorId: input.actorId, objective,
    resources: (input.resources ?? []).map((item) => item.trim()).filter(Boolean),
    obstacles: (input.obstacles ?? []).map((item) => item.trim()).filter(Boolean),
    progress: 0, status: "active", visibility: input.visibility ?? "gm_only",
    knownBy: (input.knownBy ?? []).map((item) => item.trim()).filter(Boolean), createdAt: now, updatedAt: now,
  };
  return updateWorkingCheckpoint({ ...ready, agendas: [...(ready.agendas ?? []), agenda] });
}

// Hints are GM-only candidates, not outcomes. Only current-branch saved event
// evidence can trigger them; unrelated dialogue and wall-clock time cannot.
export function offscreenFollowup(library: LibraryData, source: World, limit = 6) {
  const world = ensureWorldBranches(source, library.sessions), head = activeCheckpoint(world)!;
  const visible = new Set(head.sessionIds);
  const order = new Map(head.sessionIds.map((id, i) => [id, i]));
  const settled = new Set((world.offscreenEvents ?? []).filter(e => e.sourceSessionId).map(e => JSON.stringify([e.sourceSessionId, e.agendaId])));
  const agendas = (world.agendas ?? []).filter(a => a.status === "active");
  const pending = library.sessions.filter(s => s.worldId === world.id && visible.has(s.id) && s.recordKind !== "rules" && s.storyEvents?.some(e => e.evidence))
    .sort((a, b) => order.get(a.id)! - order.get(b.id)!)
    .flatMap(session => agendas.flatMap(agenda => {
      if (agenda.createdAt && agenda.createdAt > session.createdAt || settled.has(JSON.stringify([session.id, agenda.id]))) return [];
      const actor = world.entries.find(e => e.id === agenda.actorId);
      const names = [agenda.actor, ...(actor ? [actor.title, ...(actor.aliases ?? [])] : [])].filter(Boolean);
      const evidence = session.storyEvents!.filter(e => e.evidence && (e.kind === "time_elapsed" || names.some(name => e.evidence!.normalize("NFKC").toLowerCase().includes(name.normalize("NFKC").toLowerCase()))));
      return evidence.length ? [{ source_session_id: session.id, agenda_id: agenda.id, actor: agenda.actor, objective: agenda.objective, reason: evidence.some(e => e.kind === "time_elapsed") ? "世界内时间经过" : "事件提及行动者" }] : [];
    }));
  if (!pending.length) return undefined;
  return { audience: "gm" as const, pending_count: pending.length, candidates: pending.slice(0, limit),
    next_call: { tool: "list_world_agendas", arguments: { world_id: world.id, agenda_ids: [...new Set(pending.slice(0, limit).map(p => p.agenda_id))] } },
    instruction: "仅候选待检查，不代表NPC已行动或已获知。按需读取计划及source_session_id原文，核对知情/资源/阻碍；有依据才prepare_world_advance(source_session_id,ticks=0)审核。同一来源和计划只结算一次；不替玩家选择，不泄露暗档。" };
}

export function validateEventAdvance(library: LibraryData, world: World, update: Pick<WorldAdvance, "source_session_id" | "ticks" | "outcomes">) {
  if (!update.source_session_id) {
    if (update.ticks < 1) throw new Error("无事件来源时须明确推进至少一个时间单位");
    return;
  }
  if (update.ticks !== 0 || !update.outcomes.length) throw new Error("事件响应使用ticks=0并提供计划结果，不能重复推进故事时间");
  if ((world.offscreenEvents ?? []).some(e => e.sourceSessionId === update.source_session_id && update.outcomes.some(o => o.agenda_id === e.agendaId))) throw new Error("该来源事件与计划已经结算，不能更换advance_id重复推进");
  const candidates = offscreenFollowup(library, world, Number.MAX_SAFE_INTEGER)?.candidates ?? [];
  if (update.outcomes.some(o => !candidates.some(c => c.source_session_id === update.source_session_id && c.agenda_id === o.agenda_id))) throw new Error("事件来源不在当前分支、与计划无关或已处理；请重新读取幕后提示");
}

export function applyOffscreenAdvance(library: LibraryData, update: WorldAdvance, digest: string, currentRevision: number) {
  const index = library.worlds.findIndex((item) => item.id === update.world_id);
  if (index < 0) throw new Error("找不到目标世界");
  const world = ensureWorldBranches(library.worlds[index], library.sessions);
  if (world.activeBranchId !== update.branch_id) throw new Error("世界线已切换，请重新生成幕后推演卡");
  const existing = (world.offscreenEvents ?? []).find((event) => event.advanceId === update.advance_id);
  if (existing) {
    if (existing.digest !== digest) throw new Error("同一推演标识对应了不同内容，请重新生成审核卡");
    return { library, alreadyCommitted: true, events: (world.offscreenEvents ?? []).filter((event) => event.advanceId === update.advance_id), clock: world.clock };
  }
  if (!update.base_checkpoint_id || activeCheckpoint(world)?.id !== update.base_checkpoint_id) throw new Error("这张推演卡基于旧存档点，请重新读取世界后审核");
  if (update.expected_revision > currentRevision) throw new Error("推演卡来自未来版本");
  validateEventAdvance(library, world, update);
  if (!Number.isInteger(update.ticks) || update.ticks < 0 || update.ticks > 30) throw new Error("单次推进须为 0–30 个时间单位");
  if (world.clock?.unit && world.clock.tick > 0 && world.clock.unit !== update.unit) throw new Error("时间单位已变化，请重新生成推演卡");
  const seen = new Set<string>();
  const agendas = (world.agendas ?? []).map((item) => ({ ...item }));
  const clock = update.source_session_id ? { ...(world.clock ?? { tick: 0, unit: update.unit, label: update.label }) } : { tick: (world.clock?.tick ?? 0) + update.ticks, unit: update.unit, label: update.label.trim() || world.clock?.label || "时间推进" };
  const now = new Date().toISOString();
  const events: OffscreenEvent[] = [];
  for (const outcome of update.outcomes) {
    if (seen.has(outcome.agenda_id)) throw new Error("同一计划在一次推进中只能结算一次");
    seen.add(outcome.agenda_id);
    const agenda = agendas.find((item) => item.id === outcome.agenda_id);
    if (!agenda || agenda.status !== "active") throw new Error("幕后计划已变化，请重新读取后审核");
    if (!outcome.description.trim() || !outcome.causes.some((item) => item.trim())) throw new Error("每项结算都需要具体经过和至少一个因果依据");
    if (!Number.isInteger(outcome.progress_delta) || outcome.progress_delta < -2 || outcome.progress_delta > 2) throw new Error("进度变化必须在 -2 到 +2 之间");
    if (outcome.outcome === "stalled" && outcome.progress_delta !== 0) throw new Error("僵持不能同时推进进度");
    if (outcome.outcome === "progress" && outcome.progress_delta <= 0) throw new Error("推进结果需要正向进度");
    if (outcome.outcome === "setback" && outcome.progress_delta >= 0) throw new Error("受挫结果需要负向进度");
    agenda.progress = Math.max(0, Math.min(6, agenda.progress + outcome.progress_delta));
    // Reaching six segments creates pressure, not automatic success.
    if (outcome.outcome === "completed") agenda.status = "completed";
    if (outcome.outcome === "failed") agenda.status = "failed";
    agenda.updatedAt = now;
    events.push({
      id: makeId("offscreen"), advanceId: update.advance_id, digest,
      ...(update.source_session_id ? { sourceSessionId: update.source_session_id } : {}),
      agendaId: agenda.id, actor: agenda.actor, description: outcome.description.trim(),
      causes: outcome.causes.map((item) => item.trim()).filter(Boolean),
      progressDelta: outcome.progress_delta, outcome: outcome.outcome,
      visibility: outcome.visibility, knownBy: outcome.known_by,
      tick: clock.tick, label: clock.label, createdAt: now,
    });
  }
  if (!events.length) events.push({
    id: makeId("offscreen"), advanceId: update.advance_id, digest, agendaId: "",
    actor: "世界", description: "时间经过；没有确认任何幕后结算。", causes: [],
    progressDelta: 0, outcome: "stalled", visibility: "public", knownBy: [],
    tick: clock.tick, label: clock.label, createdAt: now,
  });
  const checkpoint = activeCheckpoint(world)!;
  const branchId = world.activeBranchId;
  const next = updateWorkingCheckpoint({ ...world, clock, agendas, offscreenEvents: [...(world.offscreenEvents ?? []), ...events] });
  if (activeCheckpoint(next)?.id === checkpoint.id) throw new Error("幕后推演未生成存档点");
  const worlds = [...library.worlds];
  worlds[index] = next;
  return { library: { ...library, worlds }, alreadyCommitted: false, events, clock, branchId };
}
