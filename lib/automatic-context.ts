import { automaticCharacterKnowledge } from "./character-knowledge";
import { activeCheckpoint, ensureWorldBranches, fetchLibraryItem, type LibraryData } from "./worldbook";
import { compileRuntimeContext, ENTRY_RENDER_BLOCKS, ENTRY_FACT_READS, estimateContextTokens } from "./runtime-compiler";
import type { SceneContinuity } from "./scene-continuity";

type ReadRequest = { tool: string; arguments: Record<string, string | number | { entry_id: string; fact_id: string }[]>; reason: string };
const encoded = /(?:data:[^;,\s]+;base64,)?[A-Za-z0-9+/]{512,}={0,2}/g;

// Read-only enrichment of the same snapshot. Round-robin pages give other
// required cards a first read before spending remaining space on a long card.
export function prepareAutomaticContext(library: LibraryData, worldId: string, action: string, budget: number, baseUrl: string, readVersion?: string, continuity?: SceneContinuity) {
  const pack = compileRuntimeContext(library, worldId, action, budget, readVersion, continuity);
  const queue: ReadRequest[] = [...(pack.rule_prompt.next_call ? [{ ...pack.rule_prompt.next_call, reason: "必读规则提示词尚未完整读取；按同一快照续读" }] : []), ...pack.context_manifest.read_before_play];
  const pending: ReadRequest[] = [];
  const completed: string[] = [], completedPlans: string[] = [], projected: string[] = [];
  const supplements: string[] = [];
  const loadedRefs = new Set([`world:${worldId}`, ...pack.context_manifest.selection.filter((item) => item.status !== "omitted").flatMap((item) => item.id ? [item.id] : [])]);
  const sealedIds = new Set([...pack.rule_prompt.blocked_entry_ids, ...pack.sealed_reference_ids.filter((id) => loadedRefs.has(id))]);
  let availableChars = 12000, reads = 0, continuedPages = 0;
  const world = ensureWorldBranches(library.worlds.find((item) => item.id === worldId)!, library.sessions);
  const agendaById = new Map((activeCheckpoint(world)?.agendas ?? world.agendas ?? []).map((agenda) => [agenda.id, agenda]));
  for (let index = 0; index < queue.length; index++) {
    const request = queue[index];
    if (request.tool === "list_world_agendas") {
      const remaining: string[] = [];
      for (const id of pack.context_manifest.missing_plan_ids) {
        const agenda = agendaById.get(id);
        const body = agenda ? JSON.stringify(agenda) : "";
        // Never truncate a plan and label it complete, or copy encoded archives.
        if (!agenda || reads >= 6 || body.length > availableChars || body.replace(encoded, "") !== body) { remaining.push(id); continue; }
        reads++;
        availableChars -= body.length;
        supplements.push(`### 相关幕后计划（进度不保证成功；遵守 visibility 与 knownBy）\n${body}`);
        completedPlans.push(id);
      }
      if (remaining.length) pending.push({ ...request, reason: `仍有 ${remaining.length} 项相关计划未读全；已自动补读的计划无需重复阅读` });
      continue;
    }
    const id = request.arguments.id;
    if (request.tool !== "fetch" || typeof id !== "string" || reads >= 6 || availableChars === 0) {
      pending.push(request);
      continue;
    }
    const offset = typeof request.arguments.offset_chars === "number" ? request.arguments.offset_chars : 0;
    const projection = pack[ENTRY_FACT_READS].get(id);
    if (!offset && projection && projection.length <= availableChars && !sealedIds.has(id)) {
      reads++;
      availableChars -= projection.length;
      supplements.push(`${projection}\nID：${id}；完整历史与证据仍可fetch。`);
      projected.push(id);
      continue;
    }
    const item = fetchLibraryItem(library, id, baseUrl, Math.min(4000, availableChars), offset);
    reads++;
    if (!item) { pending.push({ ...request, reason: "当前快照未找到该引用，请先核对 HEAD" }); continue; }
    if (offset > 0) continuedPages++;
    const body = item.text.replace(encoded, "[编码封存块已省略]");
    if (body !== item.text) sealedIds.add(id);
    supplements.push(`### ${item.title}${offset ? `（续读，自字符 ${offset} 起）` : ""}\nID：${item.id}\n${body}`);
    availableChars -= item.text.length;
    const next = item.metadata?.next_offset;
    if (typeof next === "number") queue.push({ tool: "fetch", arguments: { id, offset_chars: next }, reason: "自动补读已返回前文，继续读取剩余正文" });
    else if (!sealedIds.has(id)) completed.push(id);
  }
  for (const id of sealedIds) pending.push({ tool: "fetch", arguments: { id }, reason: "条目含编码封存块；重复读取不能恢复其可读剧情，需要核对来源，不能视为已读全" });
  const knowledge = automaticCharacterKnowledge(world, [...pack.authoritative_head.active_entity_ids, ...pack.related_ids.filter((id) => id.startsWith(`entry:${worldId}:`)).map((id) => id.slice(`entry:${worldId}:`.length))], pack.authoritative_head.protagonist_id, action);
  for (const character of knowledge.characters.filter((item) => item.omitted_count > 0)) pending.push({ tool: "inspect_character_knowledge", arguments: { world_id: worldId, character: character.character_id, ...(readVersion ? { exclude_fact_refs: character.known_secrets.map((fact) => ({ entry_id: fact.entry_id, fact_id: fact.fact_id })) } : {}) }, reason: "该角色的知情材料未完整装入；补查跳过同版本已完整载入的秘密，按 next_call 续读，不要把遗漏当成不知情" });
  for (const id of knowledge.omitted_character_ids) pending.push({ tool: "inspect_character_knowledge", arguments: { world_id: worldId, character: id }, reason: "相关角色超过自动核对数量；涉及其知识时补查" });
  for (const request of pending) { request.arguments.expected_checkpoint_id = pack.head_checkpoint_id; request.arguments.expected_branch_id = pack.branch_id!; if (readVersion) request.arguments.expected_read_version = readVersion; }
  const loadedText = [pack.rule_prompt.text, pack.text, ...supplements].join("\n");
  const knowledgeText = knowledge.characters.length ? `## 角色知情范围（仅供 GM）\n${knowledge.note}\n${knowledge.characters.map((item) => `### ${item.character} [${item.character_id}]\n${item.known_secrets.map((fact) => loadedText.includes(fact.fact) ? `[${fact.certainty}] 已知秘密 ${fact.entry_id}/${fact.fact_id}，正文见已载入规则或GM暗档。` : `[${fact.certainty}] ${fact.fact}`).join("\n") || (item.total_known ? "已登记秘密尚未装入正文，请补查。" : "未查到已登记的秘密；不能仅因 GM 知道就让角色说出。")}${item.omitted_count ? `\n另有 ${item.omitted_count} 项未装入，需补查。` : ""}`).join("\n\n")}` : "";
  let prefix = pack.text.split("\n\n## 续玩前补读检查")[0];
  let replacedExcerpts = 0;
  for (const id of [...completed, ...projected]) for (const block of pack[ENTRY_RENDER_BLOCKS].get(id) ?? []) {
    if (!prefix.includes(block)) continue;
    prefix = prefix.split(block).join(`[${id} ${projected.includes(id) ? "本轮适用事实" : "正文"}已完整载入下方自动补读；遵守其确定程度和知情范围。]`);
    replacedExcerpts++;
  }
  const text = [prefix, knowledgeText, supplements.length ? `## 自动补读（仅供 GM，沿用每条内容的知情范围）\n${supplements.join("\n\n")}` : "",
    pending.length ? `## 尚需补读\n${pending.map((item) => `${item.tool}(${JSON.stringify(item.arguments)})：${item.reason}`).join("\n")}` : "关键补读已完成；继续遵守 HEAD 与角色知情范围。"].filter(Boolean).join("\n\n");
  // Encoded archives cannot be repaired by fetching the same pages again.
  // Keep the complete manifest for compatibility; only executable reads enter
  // the bounded next-call list. All calls retain this snapshot's guards.
  const actionable = pending.filter((request) => !sealedIds.has(String(request.arguments.id ?? "")));
  const fetches = actionable.filter((request) => request.tool === "fetch");
  const otherReads = actionable.filter((request) => request.tool !== "fetch");
  const blocked = pack.rule_prompt.status === "blocked" || sealedIds.size > 0 || pack.consistency_warnings.length > 0;
  const nextCalls = blocked ? [] : [
    ...(fetches.length ? [{ tool: "fetch_many", arguments: { requests: fetches.slice(0, 12).map((request) => request.arguments), max_chars_per_item: 4000, total_chars: 12000 } }] : []),
    ...otherReads.slice(0, 4).map(({ tool, arguments: args }) => ({ tool, arguments: args })),
  ];
  return {
    ...pack, text, character_knowledge: knowledge, estimated_tokens: estimateContextTokens(text),
    context_manifest: { ...pack.context_manifest, read_before_play: pending, missing_plan_context: pending.some((item) => item.tool === "list_world_agendas"), missing_plan_ids: pack.context_manifest.missing_plan_ids.filter((id) => !completedPlans.includes(id)) },
    automatic_read: { completed_ids: completed, projected_ids: projected, completed_agenda_ids: completedPlans, continued_pages: continuedPages, replaced_excerpts: replacedExcerpts, read_count: reads, added_chars: 12000 - availableChars, pending_count: pending.length, ready_for_play: pack.rule_prompt.complete && pending.length === 0 && pack.consistency_warnings.length === 0, source_checkpoint_id: pack.head_checkpoint_id },
    read_workflow: {
      status: blocked ? "blocked" : pending.length ? "needs_context" : "ready",
      next_calls: nextCalls,
      blocked_reference_ids: [...sealedIds],
      remaining_manifest_count: blocked ? actionable.length : Math.max(0, fetches.length - 12) + Math.max(0, otherReads.length - 4),
      instruction: blocked ? "先核对规则冲突/边界、一致性警告或编码材料来源；不重复读取相同封存块，不把缺失当已读。"
        : pending.length ? "自动执行 next_calls，再沿返回的 next_call 续读；剩余项见 read_before_play。不要重新 prepare_turn 循环读取首段。若 snapshot_changed，丢弃旧页并按玩家原行动重新接档。"
        : "本轮关键补读完成。下次短回复沿用 scene_continuity.cursor，带玩家的新行动准备下一轮；不需要玩家复制参数。",
    },
  };
}
