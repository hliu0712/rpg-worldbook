import type { Checkpoint, World, WorldEntry } from "./worldbook";
import { checkConditions } from "./context-triggers";

export type ReplyCheck = { kind: "include" | "exclude" | "max_paragraphs" | "semantic"; value: string; when?: string };
export type RuleControlInput = {
  operation?: "append" | "replace" | "retire";
  duration?: "persistent" | "scene" | "chapter" | "until_tick" | "until_resolved";
  scope_label?: string; until_tick?: number; until_unit?: "scene" | "day" | "week" | "month";
  slot?: string; overrides?: string[]; checks?: ReplyCheck[];
};
export type RuleControl = Omit<RuleControlInput, "operation"> & {
  status: "active" | "retired"; version: number; sourceSessionId: string;
  anchorCheckpointId: string; anchorScene: string; anchorSceneEpoch?: string; anchorChapterId?: string;
};
const headOf = (world: World) => { const branch = world.branches?.find((item) => item.id === world.activeBranchId); return branch?.checkpoints.find((item) => item.id === branch.headId); };

export function ruleLifetime(entry: WorldEntry, world: World): "active" | "retired" | "expired" | "unresolved" {
  const control = entry.ruleControl;
  if (!control) return "active";
  if (control.status === "retired") return "retired";
  const head = headOf(world);
  if (!head) return "unresolved";
  if (control.duration === "until_tick") {
    const clock = head.clock ?? world.clock;
    if (!clock || clock.unit !== control.until_unit || control.until_tick === undefined) return "unresolved";
    return clock.tick >= control.until_tick ? "expired" : "active";
  }
  if (control.duration === "chapter") return !control.anchorChapterId ? "unresolved" : head.chapterGuidance?.id === control.anchorChapterId ? "active" : "expired";
  if (control.duration === "scene") {
    if (control.anchorSceneEpoch) return (head.sceneEpoch ?? head.id) === control.anchorSceneEpoch ? "active" : "expired";
    const points = new Map((world.branches?.find((branch) => branch.id === world.activeBranchId)?.checkpoints ?? []).map((point) => [point.id, point]));
    let cursor: Checkpoint | undefined = head;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor.id)) {
      if (cursor.currentScene !== control.anchorScene) return "expired";
      if (cursor.id === control.anchorCheckpointId) return "active";
      seen.add(cursor.id); cursor = cursor.parentId ? points.get(cursor.parentId) : undefined;
    }
    // The recorded anchor may have been pruned. Do not revive a one-scene directive.
    return "unresolved";
  }
  return "active";
}

export function ruleApplies(entry: WorldEntry, world: World, action = "") {
  const head = headOf(world), scene = head?.currentScene ?? "";
  const text = [scene, ...(head?.openThreads ?? []), action].join(" ").normalize("NFKC").toLocaleLowerCase();
  if (entry.appliesTo?.length && !entry.appliesTo.some((scope) => text.includes(scope.normalize("NFKC").toLocaleLowerCase()))) return false;
  const relevant = new Set(world.entries.filter((item) => item.id === world.protagonistId || [item.title, ...(item.aliases ?? [])].some((name) => name.length >= 2 && text.includes(name.normalize("NFKC").toLocaleLowerCase()))).map((item) => item.id));
  const states = new Map<string, NonNullable<World["stateEvents"]>[number]>();
  for (const state of world.stateEvents ?? []) states.set(`${state.subjectId ?? state.subject}:${state.field}`, state);
  return checkConditions(entry.readConditions, world, scene, relevant, [...states.values()]).matched;
}

export function activeRuleSet(world: World, action = "") {
  const all = world.entries.filter((entry) => entry.type === "规则");
  const byId = new Map(all.map((entry) => [entry.id, entry]));
  const live = all.filter((entry) => ruleLifetime(entry, world) === "active");
  const cycles = live.filter((entry) => {
    const seen = new Set<string>();
    const visit = (id: string): boolean => {
      if (id === entry.id) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return (byId.get(id)?.ruleControl?.overrides ?? []).some(visit);
    };
    return (entry.ruleControl?.overrides ?? []).some(visit);
  }).map((entry) => entry.id);
  const applicable = live.filter((entry) => ruleApplies(entry, world, action));
  const suppressed = new Set(applicable.flatMap((entry) => entry.ruleControl?.overrides ?? []));
  const entries = live.filter((entry) => !suppressed.has(entry.id));
  const slots = new Map<string, WorldEntry[]>();
  for (const entry of applicable.filter((item) => !suppressed.has(item.id))) {
    const slot = entry.ruleControl?.slot;
    if (slot) slots.set(slot, [...(slots.get(slot) ?? []), entry]);
  }
  const conflicts = [...slots].filter(([, items]) => items.length > 1 && new Set(items.map((item) => item.content)).size > 1).map(([slot, items]) => ({ slot, entry_ids: items.map((item) => item.id) }));
  return { entries, applicable: entries.filter((entry) => ruleApplies(entry, world, action)), conflicts,
    unresolved_ids: [...new Set([...cycles, ...all.filter((entry) => ruleLifetime(entry, world) === "unresolved").map((entry) => entry.id)])],
    inactive_count: all.length - entries.length };
}

export function validateRuleControl(world: World, entry: WorldEntry | undefined, input: RuleControlInput) {
  if (input.operation === "retire" && !entry) throw new Error("停用规则必须提供已有规则 ID");
  const head = headOf(world);
  if (input.duration === "scene" && !head?.currentScene) throw new Error("当前场景未登记，不能猜测临时指令边界");
  if (input.duration === "chapter" && !head?.chapterGuidance?.id) throw new Error("当前章节未登记，请使用明确结束条件或 until_resolved");
  if (input.duration === "until_tick") {
    const clock = head?.clock ?? world.clock;
    if (!clock || input.until_tick === undefined || input.until_unit !== clock.unit || input.until_tick <= clock.tick) throw new Error("临时规则需要同单位、尚未到达的世界时钟边界");
  } else if (input.until_tick !== undefined || input.until_unit !== undefined) throw new Error("时钟边界仅用于 until_tick");
  if (input.duration === "until_resolved" && !input.scope_label?.trim()) throw new Error("临时规则必须注明明确范围或结束条件");
  for (const id of input.overrides ?? []) {
    const previous = world.entries.find((item) => item.id === id);
    if (!previous || previous.type !== "规则" || id === entry?.id) throw new Error("覆盖目标必须是本世界线另一条真实规则 ID");
    const seen = new Set<string>();
    const visit = (candidate: string): boolean => {
      if (candidate === entry?.id) return true;
      if (seen.has(candidate)) return false;
      seen.add(candidate);
      return (world.entries.find((item) => item.id === candidate)?.ruleControl?.overrides ?? []).some(visit);
    };
    if (entry && visit(id)) throw new Error("规则覆盖不能形成循环");
  }
  for (const check of input.checks ?? []) if (check.kind === "max_paragraphs" && (!/^\d+$/.test(check.value) || +check.value < 1 || +check.value > 100)) throw new Error("段落上限必须为 1–100 的整数");
}

export function makeRuleControl(input: RuleControlInput, previous: RuleControl | undefined, head: Checkpoint, sessionId: string): RuleControl {
  const { operation, ...values } = input;
  return { ...previous, ...values, duration: values.duration ?? previous?.duration ?? "persistent", status: operation === "retire" ? "retired" : "active",
    version: (previous?.version ?? 0) + 1, sourceSessionId: sessionId,
    anchorCheckpointId: head.id, anchorScene: head.currentScene, anchorSceneEpoch: head.sceneEpoch ?? head.id, anchorChapterId: head.chapterGuidance?.id };
}
