import type { World } from "./worldbook";

export type SavePolicy = { mode: "manual" | "smart"; version: number; updatedAt: string };
export type SaveIntent = {
  save_trigger?: "user_request" | "natural_boundary" | "batch" | "buffer" | "do_not_save";
  boundary?: { kind: "race_result" | "negotiation_stage" | "contract_signed" | "major_choice" | "battle_resolved" | "exploration_complete" | "scene_complete" | "state_changed" | "time_elapsed"; outcome: string };
  pending_turns?: number;
  raw_text: string;
};

export function effectiveSavePolicy(world: Pick<World, "savePolicy">) {
  const configured = !!world.savePolicy;
  return {
    mode: world.savePolicy?.mode ?? "smart", version: world.savePolicy?.version ?? 0, configured,
    trigger: "event",
    instruction: "manual仅用户要求；smart持续暂存新剧情，仅明确事件结果或关键状态变化归档，回合数和篇幅不触发。用户别存优先，m本身不存，其后新剧情照常暂存。网站不能恢复未提交对话；成功静默，失败简报草稿编号。",
  };
}

export function savePolicyBrief(world: Pick<World, "savePolicy">) {
  const mode = effectiveSavePolicy(world).mode;
  return `本窗口执行规则：云端保存模式=${mode}（${mode === "manual" ? "仅用户要求时存档" : "拟好本轮正文，按save_workflow.expected_arguments调用stage_story_turn，提交玩家选择与即将发出的同一段剧情，检查source_saved，再展示正文；上轮应存却缺回执时，先用原编号核对并补暂存。按事件结果或关键变化归档"}）；m本身不存，smart下其后新剧情照常暂存。开关模式用set_world_save_policy，一次存/别存不改模式；不重复申请已有长期授权。云端HEAD不包含未提交剧情；已暂存部分按pending_autosave恢复。`;
}

export function checkSaveIntent(world: World, intent: SaveIntent, bufferReady = false) {
  const policy = effectiveSavePolicy(world);
  const skip = (reason: string) => ({ status: "save_deferred" as const, success: true, written: false, reason, save_policy: policy });
  if (intent.save_trigger === "do_not_save") return skip("用户要求本段不保存；不创建草稿。 ");
  // Existing callers predate save_trigger. They retain direct user-requested
  // saves until a policy is explicitly configured; event gating applies to smart intents.
  if (!intent.save_trigger && !policy.configured) return { status: "allowed" as const };
  if (intent.save_trigger === "user_request") return { status: "allowed" as const };
  if (!intent.save_trigger) return skip("已配置保存模式；请根据真实用户意图提供save_trigger，不要向用户重复询问工具权限。");
  if (policy.mode === "manual") return skip("本世界仅在用户要求存档时保存；未写入，也不创建草稿。");
  if (intent.save_trigger === "buffer") return bufferReady ? { status: "allowed" as const } : skip("云端缓冲尚未达到保存条件，或未提供有效缓冲引用。");
  if (intent.save_trigger === "batch") {
    return skip("已改为事件驱动；回合数不触发存档。明确事件结果或关键变化请用natural_boundary并附原文证据。");
  }
  const normalize = (text:string) => text.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  const outcome = intent.boundary?.outcome.trim();
  if (!outcome || !normalize(intent.raw_text).includes(normalize(outcome))) return skip("自然收束需要原文中可定位的明确结果；一句回复结束或m不构成收束点。");
  return { status: "allowed" as const };
}

export type DraftPatch = { path: string; value: unknown };
export function patchSaveDraft(payload: Record<string, unknown>, patches: DraftPatch[]) {
  const copy = structuredClone(payload);
  const allowed = new Set(["changes", "current_scene", "open_threads", "thread_notes", "continuation", "session_title", "session_summary", "save_trigger", "boundary", "pending_turns"]);
  for (const patch of patches) {
    if (!/^[a-z_]+(?:\[\d+\]|\.[a-z_]+)*$/.test(patch.path)) throw new Error("草稿字段路径无效");
    const parts = patch.path.match(/[a-z_]+|\d+/g)!;
    if (!allowed.has(parts[0]) || parts.some((part) => ["__proto__", "prototype", "constructor"].includes(part))) throw new Error("不能修改草稿原文、目标世界、提交编号或快照参数");
    let target: Record<string, unknown> | unknown[] = copy;
    for (const part of parts.slice(0, -1)) {
      const next: unknown = (target as Record<string, unknown>)[part];
      if (!next || typeof next !== "object" || !Object.hasOwn(target, part)) throw new Error("草稿字段不存在");
      target = next as Record<string, unknown>;
    }
    const last = parts.at(-1)!;
    if (Array.isArray(target) && (!/^\d+$/.test(last) || Number(last) >= target.length)) throw new Error("草稿数组索引不存在；新增或删除请替换完整数组");
    (target as Record<string, unknown>)[last] = patch.value;
  }
  return copy;
}
