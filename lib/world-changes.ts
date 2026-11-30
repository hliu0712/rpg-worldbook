import { resolveAuthoritativeHead } from "./state-resolver";
import type { LibraryData } from "./worldbook";

// Deliberately server-only. No cache, writes or duplicate full snapshots.
export function inspectWorldChanges(library: LibraryData, worldId: string, branchId: string, sinceId: string, offset = 0, limit = 50) {
  const { world, head } = resolveAuthoritativeHead(library, worldId);
  const base = { audience: "gm", world_id: worldId, branch_id: world.activeBranchId, checkpoint_id: head.id, since_checkpoint_id: sinceId };
  const refresh = (reason: string) => ({ ...base, requires_refresh: true, reason, changes: [], next_offset: null, next_tool: "prepare_turn" });
  if (branchId !== world.activeBranchId) return refresh("世界线已切换，不能沿用原世界线的上下文。");
  const branch = world.branches!.find((item) => item.id === world.activeBranchId)!;
  const points = new Map(branch.checkpoints.map((point) => [point.id, point]));
  const previous = points.get(sinceId);
  if (!previous) return refresh("旧检查点已过期或不属于当前世界线。");
  let cursor = head;
  const visited = new Set<string>();
  while (cursor.id !== sinceId) {
    if (visited.has(cursor.id)) return refresh("检查点链不完整，需刷新上下文。");
    visited.add(cursor.id);
    const parent = cursor.parentId ? points.get(cursor.parentId) : undefined;
    if (!parent) return refresh("发生回退、分叉或祖先记录过期，不能直接增量接续。");
    cursor = parent;
  }
  const before = new Map(previous.entries.map((entry) => [entry.id, entry]));
  const after = new Map(head.entries.map((entry) => [entry.id, entry]));
  const changes: { id: string; title: string; change: string; visibility: string }[] = [];
  for (const entry of head.entries) {
    const old = before.get(entry.id);
    if (!old || JSON.stringify(old) !== JSON.stringify(entry)) changes.push({ id: `entry:${worldId}:${entry.id}`, title: entry.title, change: old ? "updated" : "added", visibility: entry.visibility ?? "public" });
  }
  for (const entry of previous.entries) if (!after.has(entry.id)) changes.push({ id: `entry:${worldId}:${entry.id}`, title: entry.title, change: "removed", visibility: entry.visibility ?? "public" });
  const sections = (["continuation", "chapterGuidance", "stateEvents", "agendas", "offscreenEvents", "clock", "currentScene", "openThreads", "sessionIds", "threadNotes"] as const).filter((key) => JSON.stringify(previous[key]) !== JSON.stringify(head[key]));
  return { ...base, requires_refresh: sections.length > 0, changed_sections: sections, changes: changes.slice(offset, offset + limit), total_changes: changes.length, next_offset: offset + limit < changes.length ? offset + limit : null,
    note: "MCP 翻页原样沿用 next_call，snapshot_changed 时重新接档，不拼接不同版本。检查点比较不枚举网页设置等非检查点修改；读取版本校验只保证分页基于同一读取内容。删除项应从旧上下文移除；新增/更新项可 fetch_many 补读。新行动仍需 prepare_turn 选取当前相关记忆；此结果不能代替续玩包，含暗档标题时不得向玩家泄露。" };
}
