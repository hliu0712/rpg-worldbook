import { activeCheckpoint, type World, type MutationAudit } from "./worldbook";

export function storyHandoff(world: World, audit: MutationAudit, revision: number, submitted: number, skipped?: number) {
  const head = activeCheckpoint(world)!;
  return { audience: "gm", world_id: world.id, branch_id: world.activeBranchId, committed_checkpoint_id: audit.resultCheckpoint,
    current_checkpoint_id: head.id, current_revision: revision, current_scene: head.currentScene,
    applied_entry_ids: [...new Set(audit.changesApplied)], applied_state_ids: audit.statesApplied,
    submitted_change_count: submitted, unselected_change_count: skipped ?? null,
    current_open_threads: head.openThreads,
    invalidate: "更新上述实体和状态的旧上下文；未勾选项不代表已写入。当前 HEAD 优先于旧审核卡和提交时存档点。",
    next_call: { tool: "resume_world", arguments: { world_id: world.id } },
    instruction: "继续剧情前按玩家的新行动刷新续玩包。回执只报告已验证写入，不代表可以把秘密或未审核内容叙述给玩家。" };
}
