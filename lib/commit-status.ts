import { activeCheckpoint, ensureWorldBranches, type LibraryData } from "./worldbook";

export function inspectCommitStatus(library: LibraryData, worldId: string, id: string, kind: "story" | "advance") {
  const source = library.worlds.find((world) => world.id === worldId && !library.deletedWorldIds?.includes(world.id));
  if (!source) return { status: "world_missing", message: "世界不存在或已删除；不要重新创建世界或重放旧卡。" };
  const world = ensureWorldBranches(source, library.sessions), head = activeCheckpoint(world)!;
  const base = { world_id: worldId, mutation_id: id, kind, current_branch_id: world.activeBranchId, current_checkpoint_id: head.id };
  let current = false, recorded = false, count = 0;
  if (kind === "story") {
    const session = library.sessions.find((item) => item.worldId === worldId && item.id === `session-${id}`);
    recorded = !!session;
    current = !!session && head.sessionIds.includes(session.id);
    count = session?.changeCount ?? 0;
  } else {
    const events = (head.offscreenEvents ?? world.offscreenEvents ?? []).filter((event) => event.advanceId === id);
    current = events.length > 0;
    recorded = current || !!world.branches?.some((branch) => branch.checkpoints.some((point) => point.offscreenEvents?.some((event) => event.advanceId === id)));
    count = events.length;
  }
  return { ...base, status: current ? "committed_current" : recorded ? "recorded_elsewhere" : "not_found", recorded_count: count,
    message: current ? "此标识的存档记录存在于当前 HEAD；没有再次写入。记录存在不证明它与另一个复用同标识的提案内容一致。" : recorded ? "曾经写入，但已回退或属于其他世界线；不要重放旧卡。" : "当前可查询记录中未找到此标识；可能未提交、仍在执行，或历史已过期，不能据此生成新标识重复写入。",
    next_call: current || recorded ? { tool: "resume_world", arguments: { world_id: worldId } } : null };
}
