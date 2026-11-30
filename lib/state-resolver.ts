import { createKnowledgeResolver } from "./character-knowledge";
import { resolveProtagonist, activeCheckpoint, copyEntries, currentState, ensureWorldBranches, type LibraryData, type WorldEntry } from "./worldbook";

export function resolveAuthoritativeHead(library: LibraryData, worldId: string) {
  const source = library.worlds.find((item) => item.id === worldId);
  if (!source) throw new Error("找不到目标世界");
  const world = ensureWorldBranches(source, library.sessions);
  const head = activeCheckpoint(world);
  if (!head || world.branches?.find((item) => item.id === world.activeBranchId)?.headId !== head.id) throw new Error("世界线 HEAD 缺失，请先修复存档");
  const entrySnapshot = copyEntries;
  if (JSON.stringify(world.chapterGuidance) !== JSON.stringify(head.chapterGuidance)) throw new Error("章节指导与 HEAD 不一致，请核对存档后再续玩。");
  if (source.branches?.length && (JSON.stringify(entrySnapshot(world.entries)) !== JSON.stringify(entrySnapshot(head.entries)) || JSON.stringify(world.stateEvents ?? []) !== JSON.stringify(head.stateEvents))) {
    throw new Error("世界当前实体或状态与分支 HEAD 不一致；已停止续玩，避免旧记录覆盖正史");
  }
  const protagonist = resolveProtagonist(world);
  const states = currentState(world);
  const resolver = createKnowledgeResolver(world);
  const protagonistStates = protagonist ? states.filter(state => {
    if (state.subjectId) return state.subjectId === protagonist.id;
    const match = resolver.identity(state.subject);
    return match.status === "resolved" && match.candidates[0].id === protagonist.id;
  }) : [];
  const context = [head.currentScene, ...head.openThreads].join(" ").toLocaleLowerCase();
  const activeEntities = world.entries.filter((entry: WorldEntry) => entry.id !== protagonist?.id && entry.type !== "规则" && entry.type !== "事件" &&
    [entry.title, ...(entry.aliases ?? [])].some((name) => name.length >= 2 && context.includes(name.toLocaleLowerCase())));
  const sessions = new Map(library.sessions.filter((session) => session.worldId === world.id).map((session) => [session.id, session]));
  const timeline = head.sessionIds.map((id) => sessions.get(id)).filter((item) => !!item && item.recordKind !== "rules" && item.recordKind !== "design").slice(-30).reverse();
  return {
    world, head, protagonist, protagonistStates, states, activeEntities, timeline,
    warnings: protagonist ? [] : ["尚未指定主角；请在世界设置中选择主角，续玩包才能固定主角卡和关键状态。"],
  };
}
