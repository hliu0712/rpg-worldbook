import { effectiveCertainty, hasCurrentFacts, type World } from "./worldbook";
import { activeRuleSet } from "./rule-lifecycle";

import { CHARTER_PROMPT, CHARTER_VERSION } from "./global-rules";

export const RULE_PROMPT_PAGE_CHARS = 80_000;
const encoded = /(?:data:[^;,\s]+;base64,)?[A-Za-z0-9+/]{512,}={0,2}/g;

// Read projection only. Rules are independent of narrative retrieval/ranking and
// its token budget. Keep every scope and certainty label; never summarize rules.
export function compileRulePrompt(world: World, readVersion?: string, offset = 0, maxChars = RULE_PROMPT_PAGE_CHARS, action = "") {
  const branch = world.branches?.find((item) => item.id === world.activeBranchId);
  const selection = activeRuleSet(world, action);
  const entries = selection.entries.sort((a, b) => a.id.localeCompare(b.id));
  let duplicateFacts = 0;
  const blocked: string[] = [];
  const blocks = entries.map((entry) => {
    const structured = hasCurrentFacts(entry);
    const seenFacts = new Set<string>();
    const lines = structured ? entry.atomicFacts!.slice(entry.activeFactsStart ?? 0).flatMap((fact) => {
      const identity = JSON.stringify([fact.text.trim(), fact.certainty, fact.memoryKind, [...fact.appliesTo].sort(), [...fact.knownBy].sort(), !!fact.correction]);
      if (seenFacts.has(identity)) { duplicateFacts++; return []; }
      seenFacts.add(identity);
      const marks = [fact.certainty !== "confirmed" ? fact.certainty : "", fact.memoryKind === "state" ? "历史状态" : "",
        fact.appliesTo.length ? `范围:${fact.appliesTo.join("、")}` : "", fact.knownBy.length ? `知情:${fact.knownBy.join("、")}` : "", fact.correction ? "修正对应旧条款" : ""].filter(Boolean);
      return [`${marks.length ? `[${marks.join(";")}] ` : ""}${fact.text}`];
    }) : [];
    const body = structured ? [entry.content.slice(0, entry.legacyContentLength ?? 0), ...lines].filter(Boolean).join("\n") : entry.content;
    const text = [
      entry.visibility === "gm_only" ? "【GM暗档】" : "",
      effectiveCertainty(entry) !== "confirmed" ? `[${effectiveCertainty(entry)}]` : "",
      entry.appliesTo?.length ? `适用范围：${entry.appliesTo.join("、")}` : "",
      entry.readConditions ? `生效条件：${JSON.stringify(entry.readConditions)}` : "",
      entry.ruleControl?.scope_label ? `有效范围：${entry.ruleControl.scope_label}` : "",
      entry.ruleControl?.duration && entry.ruleControl.duration !== "persistent" ? `临时：${entry.ruleControl.duration}${entry.ruleControl.until_tick !== undefined ? ` <${entry.ruleControl.until_tick} ${entry.ruleControl.until_unit}` : ""}` : "",
      entry.knownBy?.length ? `知情者：${entry.knownBy.join("、")}` : "",
      entry.subtitle && !body.includes(entry.subtitle) ? entry.subtitle : "",
      body,
      ...(entry.secretFacts ?? []).map((fact) => `【GM暗档；${fact.certainty}；知情者：${fact.knownBy.join("、") || "未登记"}】${fact.text}`),
    ].filter(Boolean).join("\n");
    const clean = text.replace(encoded, "[编码材料不可作为可读规则；需核对来源]");
    if (clean !== text) blocked.push(entry.id);
    return clean;
  });
  const groups = new Map<string, { titles: string[]; text: string }>();
  blocks.forEach((body, index) => {
    const key = JSON.stringify([body, entries[index].ruleControl?.checks ?? []]);
    const previous = groups.get(key);
    if (previous) previous.titles.push(entries[index].title);
    else groups.set(key, { titles: [entries[index].title], text: body });
  });
  const fullText = [
    CHARTER_PROMPT,
    `# ${world.name}｜必读规则与回复生成提示词`,
    "仅供GM；读全后按HEAD生成，再自检语言、排版、节奏、玩家选择权、机制及知情边界。遵守平台更高优先级要求。范围/生效条件满足才执行；claim/inference/disputed及历史状态不作确认指令。未知情内容不进玩家叙述或NPC台词。读取不写入。",
    ...[...groups.values()].map((group) => `## ${group.titles.join(" / ")}\n${group.text}`),
    !entries.length ? "当前世界没有附加规则。" : "",
    selection.conflicts.length || selection.unresolved_ids.length ? "规则冲突或边界待核，先核对返回的规则ID，不自行选边或当作已过期。" : "回复前按有效规则自检；可计算检查调用validate_turn，只处理违规项与待语义复核ID。",
  ].filter(Boolean).join("\n\n");
  const end = Math.min(fullText.length, offset + maxChars);
  const blockedRules = blocked.length > 0 || selection.conflicts.length > 0 || selection.unresolved_ids.length > 0;
  const complete = offset === 0 && end === fullText.length && !blockedRules;
  const expected = { world_id: world.id, ...(branch ? { expected_checkpoint_id: branch.headId, expected_branch_id: branch.id } : {}), ...(readVersion ? { expected_read_version: readVersion } : {}) };
  return {
    status: blockedRules ? "blocked" as const : end < fullText.length ? "needs_rules" as const : "complete" as const,
    complete, charter_version: CHARTER_VERSION, inactive_rule_count: selection.inactive_count, merged_rule_count: blocks.length - groups.size, deduplicated_fact_count: duplicateFacts, conflicts: selection.conflicts, unresolved_rule_ids: selection.unresolved_ids, required_before_generation: true, visibility: "gm_only" as const,
    world_id: world.id, branch_id: branch?.id ?? null, checkpoint_id: branch?.headId ?? null,
    ...(readVersion ? { source_read_version: readVersion } : {}),
    source_entry_ids: entries.map((entry) => `entry:${world.id}:${entry.id}`),
    ...(selection.applicable.some((entry) => entry.ruleControl?.checks?.some((check) => check.when && check.when !== "always")) ? { check_events: [...new Set(selection.applicable.flatMap((entry) => (entry.ruleControl?.checks ?? []).flatMap((check) => check.when && check.when !== "always" ? [check.when] : [])))] } : {}),
    blocked_entry_ids: blocked.map((id) => `entry:${world.id}:${id}`),
    total_chars: fullText.length, start_char: offset, end_char: end,
    text: fullText.slice(offset, end),
    next_call: !blockedRules && end < fullText.length ? { tool: "read_world_rules", arguments: { ...expected, charter_version: CHARTER_VERSION, offset_chars: end, max_chars: maxChars, ...(action ? { player_action: action } : {}) } } : null,
    instruction: blockedRules ? "规则含不可读编码材料、冲突或边界待核；先核对来源及返回ID。"
      : end < fullText.length ? "规则超过单次返回上限；先原样执行 next_call，按同一读取版本拼接完整提示词，再生成回复。不得将首段视为完整规则。"
      : offset > 0 ? "这是规则提示词的最后一页；与同快照此前各页按 start_char 拼接后才算完整读取。"
      : "已读全；按规则→continuation→HEAD/text生成并自检。",
  };
}
