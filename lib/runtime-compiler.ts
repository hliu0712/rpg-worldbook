import { offscreenFollowup } from "./offscreen";
import { effectiveSavePolicy, savePolicyBrief } from "./save-policy";
import { threadReminders } from "./thread-tracker";
import { effectiveCertainty, effectiveMemoryTier, hasCurrentFacts, type LibraryData, type WorldEntry, type StateEvent } from "./worldbook";
import { resolveAuthoritativeHead } from "./state-resolver";
import { selectEntryFacts } from "./fact-context";
import { checkConditions, relatedEntryDistances } from "./context-triggers";
import { continuityEntries, type SceneContinuity } from "./scene-continuity";
import { chapterBrief } from "./chapter-guidance";
import { memoryMaintenanceView } from "./memory-maintenance";
import { APP_VERSION } from "./version";
import { compileRulePrompt } from "./rule-prompt";

const sealed = /(?:data:[^;,\s]+;base64,)?[A-Za-z0-9+/]{512,}={0,2}/g;
const tokenUnits = (value: string) => {
  const chinese = (value.match(/[\u3400-\u9fff]/g) ?? []).length;
  return chinese * 22 + (value.length - chinese) * 5;
};
export const estimateContextTokens = (value: string) => Math.ceil(tokenUnits(value) / 20);
const tokens = estimateContextTokens;
const safe = (value: string) => value.replace(sealed, "[大型封存数据已省略；需要时单独 fetch]");
const ref = (worldId: string, id: string) => `entry:${worldId}:${id}`;
const normal = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase();
// Internal render references are not part of JSON tool output.
export const ENTRY_RENDER_BLOCKS = Symbol("entry-render-blocks");
export const ENTRY_FACT_READS = Symbol("entry-fact-reads");
type ContextItem = { layer: string; id?: string; agendaId?: string; text: string; player?: string; state?: StateEvent; reason: string };

export function compileRuntimeContext(library: LibraryData, worldId: string, playerAction: string, budget = 16000, readVersion?: string, continuity?: SceneContinuity) {
  const { world, head, protagonist, protagonistStates, activeEntities, timeline, states, warnings } = resolveAuthoritativeHead(library, worldId);
  const rulePrompt = compileRulePrompt(world, readVersion, 0, undefined, playerAction);
  const savePolicy = effectiveSavePolicy(world);
  const sessionInstruction = savePolicyBrief(world);
  const reminders = threadReminders(world, head, playerAction);
  const maintenance = memoryMaintenanceView(world, head);
  const archived = new Map(world.entries.flatMap((entry) => { const archive = maintenance.archiveFor(entry); return archive ? [[entry.id, archive] as const] : []; }));
  const publicThreads = head.openThreads.filter((text) => head.threadNotes?.find((note) => note.text === text)?.visibility !== "gm_only");
  const branch = world.branches!.find((item) => item.id === world.activeBranchId)!;
  const continuityState = continuityEntries(continuity, { world_id: worldId, branch_id: branch.id, checkpoint_id: head.id, read_version: readVersion ?? "" }, playerAction);
  const carriedIds = new Set(continuityState.entryIds.filter((id) => id !== protagonist?.id && world.entries.some((entry) => entry.id === id)));
  const continuationContext = normal([head.continuation?.phase, head.continuation?.awaiting, head.continuation?.pending_choice].filter(Boolean).join(" "));
  const context = normal([head.currentScene, ...head.openThreads, continuationContext, playerAction, ...world.entries.filter((entry) => carriedIds.has(entry.id)).map((entry) => entry.title), ...continuityState.scopes].join(" "));
  const action = normal(playerAction);
  const immediateContext = normal([playerAction, continuationContext].join(" "));
  const matches = (value: string, haystack = context) => normal(value).length >= 2 && haystack.includes(normal(value));
  const protagonistNames = new Set(protagonist ? [protagonist.title, ...(protagonist.aliases ?? []), ...(protagonist.triggers ?? [])].map(normal) : []);
  const tagNames = (entry: WorldEntry) => entry.tags.map((tag) => tag.replace(/^(?:角色|人物|地点|势力|物品|规则|事件|任务|其他|类别)[:：]/, ""));
  const names = (entry: WorldEntry) => [entry.title, ...(entry.aliases ?? []), ...entry.triggers, ...(entry.appliesTo ?? []), ...tagNames(entry)]
    .filter((name) => entry.id === protagonist?.id || !protagonistNames.has(normal(name)));
  const entryByRef = new Map(world.entries.map((entry) => [ref(world.id, entry.id), entry]));
  const matched = new Map(world.entries.map((entry) => { const terms = names(entry); return [entry.id, { context: terms.some((name) => matches(name)), action: terms.some((name) => matches(name, action)) }]; }));
  const mentions = (entry: WorldEntry) => matched.get(entry.id)!.context || carriedIds.has(entry.id);
  const activeIds = new Set([...activeEntities.map((entry) => entry.id), ...world.entries.filter((entry) => entry.id !== protagonist?.id && entry.type !== "事件" && entry.type !== "规则" && mentions(entry)).map((entry) => entry.id)]);
  const distances = relatedEntryDistances(world.entries, new Set([...activeIds, ...world.entries.filter(mentions).map((entry) => entry.id)]), protagonist?.id);
  const associated = (entry: WorldEntry) => (distances.get(entry.id) ?? 0) > 0;
  const rank = (entry: WorldEntry) => matched.get(entry.id)!.action ? 4 : mentions(entry) ? 3 : associated(entry) ? 3 - distances.get(entry.id)! : 0;
  const ranked = (entries: WorldEntry[]) => entries.sort((a, b) => rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt));
  const conditionResults = new Map(world.entries.map((entry) => [entry.id, checkConditions(entry.readConditions, world, head.currentScene, new Set([...activeIds, ...carriedIds, ...(protagonist ? [protagonist.id] : [])]), states)]));
  const triggered = (entry: WorldEntry) => !!entry.readConditions && Object.values(entry.readConditions).some((conditions) => conditions.length > 0) && conditionResults.get(entry.id)!.matched;
  const automatic = (entry: WorldEntry) => (entry.mode !== "manual" || !!entry.tier) && conditionResults.get(entry.id)!.matched;
  const inScope = (entry: WorldEntry) => !entry.appliesTo?.length || entry.appliesTo.some((scope) => matches(scope)) || hasCurrentFacts(entry) && entry.atomicFacts!.slice(entry.activeFactsStart ?? 0).some((fact) => fact.tier === "high" && fact.certainty === "confirmed" && !fact.appliesTo.length);
  const coreEntries = world.entries.filter((entry) => entry.type !== "规则" && automatic(entry) && effectiveMemoryTier(entry) === "high" && inScope(entry));
  const coreOnly = (entry: WorldEntry) => entry.id !== protagonist?.id && !mentions(entry) && !associated(entry) && !triggered(entry) && !activeEntities.includes(entry);
  const factSelection = new Map<string, Array<{ fact_id: string; source_session_id: string; certainty: string; tier: string; status: string; reason: string }>>();
  const renderedBlocks = new Map<string, Set<string>>();
  const factReads = new Map<string, string>();
  const remember = (id: string, text: string) => { if (!renderedBlocks.has(id)) renderedBlocks.set(id, new Set()); renderedBlocks.get(id)!.add(text); return text; };
  const clipped = new Set<string>(), sealedIds = new Set<string>();
  const excerpt = (body: string, max: number, id: string) => {
    const clean = safe(body);
    if (clean !== body) sealedIds.add(id);
    if (clean.length <= max) return clean;
    clipped.add(id);
    // Keep both identity/setup and the newest appended facts; this is an excerpt,
    // never a generated summary or an authority over the state ledger.
    const first = Math.floor(max * .4), last = max - first;
    return `${clean.slice(0, first)}\n[…中段省略…]\n${clean.slice(-last)}\n[正文已截短；完整条目请 fetch ${id}]`;
  };
  const render = (entry: WorldEntry, max = 2000) => {
    const archive = archived.get(entry.id);
    const explicitRecall = [entry.title, ...(entry.aliases ?? [])].some((name) => matches(name, action)) || carriedIds.has(entry.id) || triggered(entry);
    if (archive && !explicitRecall) {
      return remember(ref(world.id, entry.id), safe(`### [已结束事件摘要] ${entry.title}\nID：${ref(world.id, entry.id)}\n${archive.summary}\n[原文摘录；${archive.omittedFactCount ? `另有 ${archive.omittedFactCount} 条未展开；` : ""}历史结果不覆盖当前状态。追问细节请 fetch ${ref(world.id, entry.id)}，来源见 inspect_memory_maintenance。]`));
    }
    const projection = selectEntryFacts(entry, context, immediateContext, coreOnly(entry), activeIds);
    let body = "";
    if (projection) {
      const chosen = new Set<string>();
      const fullLines: string[] = [];
      for (const fact of projection.facts) {
        const line = `- [${fact.certainty}; ${fact.tier}; ${fact.id}; 来源 ${fact.sourceSessionId}] ${fact.text}${fact.memoryKind === "state" ? " [历史状态陈述；缺账本当前值时现状未核实，不恢复为当前值]" : ""}${fact.appliesTo.length ? `（适用：${fact.appliesTo.join("、")}）` : ""}${fact.knownBy.length ? `（知情者：${fact.knownBy.join("、")}）` : ""}${fact.correction ? " [修正证据；对应旧说法需核对，不作废无关事实]" : ""}`;
        fullLines.push(line);
        if (body.length + line.length <= max) { body += `${body ? "\n" : ""}${line}`; chosen.add(fact.id); }
        else clipped.add(ref(world.id, entry.id));
      }
      if (!projection.legacy && entry.visibility !== "gm_only" && !entry.secretFacts?.length) {
        const full = fullLines.join("\n");
        if (safe(full) === full) factReads.set(ref(world.id, entry.id), `### ${entry.title}｜本轮适用事实（非整卡历史）\n${full}`);
      }
      if (projection.legacy) body += `\n【旧正文兼容摘录；逐条确定程度以原文为准】\n${excerpt(projection.legacy, Math.max(200, max - body.length), ref(world.id, entry.id))}`;
      factSelection.set(entry.id, projection.candidates.map((fact) => {
        const representative = projection.representatives.get(fact.id);
        const duplicate = representative && representative !== fact.id && chosen.has(representative);
        return { fact_id: fact.id, source_session_id: fact.sourceSessionId, certainty: fact.certainty, tier: fact.tier,
          status: chosen.has(fact.id) ? "included" : duplicate ? "merged" : "omitted",
          reason: chosen.has(fact.id) ? "核心事实或本轮相关事实" : duplicate ? `相同事实合并读取，代表 ${representative}；本条来源保留` : fact.memoryKind === "state" ? "当前值从权威状态账本读取" : projection.facts.includes(fact) ? "事实长度超过本卡装入上限" : "不符合本轮范围或仅装入核心" };
      }));
    } else body = excerpt(entry.content, max, ref(world.id, entry.id));
    return remember(ref(world.id, entry.id), safe(`### [${entry.type} / ${effectiveMemoryTier(entry)} / ${entry.memoryKind ?? "fixed"} / ${effectiveCertainty(entry)}] ${entry.title}\nID：${ref(world.id, entry.id)}\n${entry.tags.length ? `标签：${entry.tags.slice(0, 8).join("、").slice(0, 200)}\n` : ""}${body || "当前值见状态账本；本轮没有符合范围的固定事实。"}`));
  };
  const stateLine = (state: StateEvent) => safe(`- ${state.visibility === "gm_only" ? "【GM暗档】" : ""}${protagonist && state.subjectId === protagonist.id ? protagonist.title : state.subject}｜${state.field}：${state.to}${state.visibility === "gm_only" ? `（知情者：${state.knownBy?.join("、") || "暂无"}）` : ""}`);
  const hard = safe([
    `# ${world.name}｜GM 运行时上下文（暗档不得直接叙述）`,
    sessionInstruction,
    "先读全rule_prompt，再按continuation和本包续接；未读全先补齐。",
    "## AUTHORITATIVE_HEAD", `世界线：${branch.name} [${branch.id}]`, `HEAD：${head.id}`, `题材：${world.genre}`, `世界前提：${excerpt(world.premise, 600, `world:${world.id}`)}`,
    `当前场景：${head.currentScene || "尚未记录"}`, `世界时间：${head.clock?.label ?? world.clock?.label ?? "尚未记录"}`,
    `玩家本轮行动：${playerAction || "继续当前场景"}`, `未完成线索：${head.openThreads.join("；") || "暂无"}`,
    "当前状态账本优先于人物卡中的历史段落；截短内容不是完整规则或完整暗档。",
    protagonist ? `## 当前主角人物卡\n${render(protagonist, Math.min(2400, Math.max(300, Math.floor(budget * .15))))}` : `## 主角未指定\n${warnings.join("；")}`,
    `## 主角当前状态与知识边界\n${protagonistStates.map(stateLine).join("\n") || "尚无结构化状态"}`,
    chapterBrief({...world,agendas:head.agendas??world.agendas},head.currentScene,new Set([...activeIds,...(protagonist?[protagonist.id]:[])]),states),
  ].join("\n\n"));
  const hardPlayer = safe([
    `# ${world.name}｜玩家已知记忆`, `世界线：${branch.name}`, `当前场景：${head.currentScene || "尚未记录"}`,
    `世界时间：${head.clock?.label ?? world.clock?.label ?? "尚未记录"}`, `未完成线索：${publicThreads.join("；") || "暂无"}`,
    protagonist && protagonist.visibility !== "gm_only" ? render(protagonist, Math.min(2400, Math.max(300, Math.floor(budget * .15)))) : "",
    ...protagonistStates.filter((state) => state.visibility !== "gm_only").map(stateLine),
  ].filter(Boolean).join("\n\n"));
  const publicActive = activeEntities.filter((entry) => entry.visibility !== "gm_only" && automatic(entry) && inScope(entry) && (effectiveMemoryTier(entry) !== "low" || matched.get(entry.id)!.action || names(entry).some((name) => matches(name, continuationContext)) || carriedIds.has(entry.id)));
  const publicCore = coreEntries.filter((entry) => entry.visibility !== "gm_only" && entry.type !== "规则" && entry.id !== protagonist?.id && !publicActive.includes(entry));
  const relatedCandidates = ranked(world.entries.filter((entry) => entry.visibility !== "gm_only" && entry.id !== protagonist?.id && !publicActive.includes(entry) && !publicCore.includes(entry) && entry.type !== "规则" && automatic(entry) && inScope(entry) && (mentions(entry) || associated(entry) || triggered(entry)) && (effectiveMemoryTier(entry) !== "low" || matched.get(entry.id)!.action || names(entry).some((name) => matches(name, continuationContext)) || triggered(entry) || carriedIds.has(entry.id))));
  const related = relatedCandidates.slice(0, 12);
  const criticalEntries = new Set([...publicActive, ...relatedCandidates.filter((entry) => mentions(entry) || triggered(entry))].map((entry) => ref(world.id, entry.id)));
  const hidden = ranked(world.entries.filter((entry) => entry.type !== "规则" && automatic(entry) && inScope(entry) && (entry.visibility === "gm_only" || entry.secretFacts?.length) &&
    (entry.id === protagonist?.id || mentions(entry) || associated(entry) || activeEntities.includes(entry) || triggered(entry) || entry.visibility === "gm_only" && coreEntries.includes(entry))));
  const relevantStates = states.filter((state) => !protagonistStates.includes(state) && (matches(state.subject) || [...publicActive, ...related, ...hidden].some((entry) => entry.id === state.subjectId)));
  const hiddenItem = (entry: WorldEntry): ContextItem => ({ layer: "D GM_HIDDEN", id: ref(world.id, entry.id), reason: entry.id === protagonist?.id ? "主角知识边界" : "相关实体暗档", text: remember(ref(world.id, entry.id), `### ${entry.title} [GM暗档]\n${excerpt([entry.visibility === "gm_only" ? entry.content : "", ...(entry.secretFacts ?? []).map((fact) => `- ${fact.text}（${fact.certainty}；知情者：${fact.knownBy.join("、") || "暂无"}）`)].join("\n"), 1600, ref(world.id, entry.id))}`) });
  const actorMatches = (actor: string) => matches(actor) || [...actor].some((_, index) => index < actor.length - 1 && matches(actor.slice(index, index + 2)));
  const agendas = (head.agendas ?? world.agendas ?? []).filter((agenda) => agenda.status === "active" && (actorMatches(agenda.actor) || activeIds.has(agenda.actorId ?? "")));
  const optional: ContextItem[] = [
    ...publicCore.map((entry) => ({ layer: "A CORE_FACTS", id: ref(world.id, entry.id), text: render(entry), player: render(entry), reason: "已确认核心事实优先装入；整卡历史不常驻" })),
    ...reminders.items.filter((item) => item.matched_keywords.length || item.deadline_status === "due_or_overdue").map((item) => ({ layer: "B ACTIVE_CONTEXT", text: safe(`线索提醒：${item.text}｜${item.reason}｜知情者：${item.known_by.join("、") || "未注明"}`), player: item.visibility === "gm_only" ? undefined : safe(`线索提醒：${item.text}｜${item.reason}`), reason: "已有线索的相关性或期限提醒，不自动推进" })),
    ...publicActive.map((entry) => ({ layer: "B ACTIVE_CONTEXT", id: ref(world.id, entry.id), text: render(entry), player: render(entry), reason: "当前场景或未完线索中的实体" })),
    ...relevantStates.map((state) => ({ layer: "B ACTIVE_CONTEXT", id: `state:${world.id}:${state.id}`, text: stateLine(state), player: state.visibility === "gm_only" ? undefined : stateLine(state), state, reason: "相关实体的权威当前状态" })),
    ...hidden.map(hiddenItem),
    ...agendas.map((agenda) => { const text = safe(`${agenda.actor}｜计划：${agenda.objective}｜进度 ${agenda.progress}/6\n资源：${agenda.resources.join("；")}\n阻碍：${agenda.obstacles.join("；")}\n知情者：${agenda.knownBy.join("、") || "暂无"}（进度不保证成功）`); return { layer: "D GM_HIDDEN", agendaId: agenda.id, text, player: agenda.visibility === "public" ? text : undefined, reason: "相关实体进行中的计划" }; }),
    ...timeline.slice(0, 6).map((session) => ({ layer: "C RECENT_TIMELINE", id: `session:${world.id}:${session!.id}`, text: `- ${session!.title} [${session!.id}]：${excerpt(session!.summary, 360, `session:${world.id}:${session!.id}`)}`, reason: "最近六轮剧情" })),
    ...related.map((entry) => ({ layer: "B ACTIVE_CONTEXT", id: ref(world.id, entry.id), text: render(entry), player: render(entry), reason: rank(entry) === 4 ? "本轮行动直接命中" : rank(entry) === 3 ? carriedIds.has(entry.id) ? "同快照短回复沿用相关实体" : "场景或线索命中" : `登记关联 ${distances.get(entry.id)} 层（不代表在场或知情）` })),
    ...(head.offscreenEvents ?? world.offscreenEvents ?? []).slice(-8).reverse().filter((event) => actorMatches(event.actor)).map((event) => ({ layer: "D GM_HIDDEN", text: safe(`${event.actor}：${event.description}（${event.label}）`), player: event.visibility === "public" ? safe(`${event.actor}：${event.description}`) : undefined, reason: "相关实体的近期幕后结果" })),
    ...timeline.slice(6, 30).map((session) => ({ layer: "C RECENT_TIMELINE", id: `session:${world.id}:${session!.id}`, text: `- ${session!.title} [${session!.id}]：${excerpt(session!.summary, 360, `session:${world.id}:${session!.id}`)}`, reason: "较早的近期剧情" })),
    ...states.filter((state) => !protagonistStates.includes(state) && !relevantStates.includes(state)).slice(0, 30).map((state) => ({ layer: "B ACTIVE_CONTEXT", id: `state:${world.id}:${state.id}`, text: stateLine(state), player: state.visibility === "gm_only" ? undefined : stateLine(state), state, reason: "其他当前状态（预算允许时补充）" })),
  ];
  const included: ContextItem[] = [], omitted: ContextItem[] = [];
  const format = (items: ContextItem[], player = false) => {
    const groups = new Map<string, string[]>();
    for (const item of items) { const value = player ? item.player : item.text; if (value) groups.set(item.layer, [...(groups.get(item.layer) ?? []), safe(value)]); }
    return [...groups].map(([layer, values]) => `## ${layer}\n${values.join("\n\n")}`).join("\n\n");
  };
  // Token units are additive before rounding. Count each heading once and
  // each body once, instead of rebuilding and rescanning the whole prefix.
  let usedUnits = tokenUnits(hard);
  const usedLayers = new Set<string>();
  for (const item of optional) {
    const units = tokenUnits(safe(item.text)) + tokenUnits("\n\n") + (usedLayers.has(item.layer) ? 0 : tokenUnits(`## ${item.layer}\n`));
    if (Math.ceil((usedUnits + units) / 20) <= budget) { included.push(item); usedUnits += units; usedLayers.add(item.layer); }
    else omitted.push(item);
  }
  const footer = () => {
    const ids = [...new Set([
      ...relatedCandidates.slice(12).filter((entry) => criticalEntries.has(ref(world.id, entry.id))).map((entry) => ref(world.id, entry.id)),
      ...(protagonist && clipped.has(ref(world.id, protagonist.id)) ? [ref(world.id, protagonist.id)] : []),
      ...optional.filter((item) => item.id && (item.layer === "A CORE_FACTS" || item.layer === "E POLICY_PACK" || item.layer === "D GM_HIDDEN" || criticalEntries.has(item.id!) || !!item.state && relevantStates.includes(item.state)) && (!included.includes(item) || clipped.has(item.id))).flatMap((item) => item.id ? [item.id] : []),
    ])];
    const missingPlan = omitted.some((item) => item.reason === "相关实体进行中的计划");
    return ids.length || missingPlan ? `## 续玩前补读检查\n若本对话尚未读过这些条目的当前版本，先 fetch；已读且版本未变可复用。\n${ids.slice(0, 8).map((id) => `- ${id}`).join("\n")}${ids.length > 8 ? `\n另有 ${ids.length - 8} 项，请 inspect_turn_context 查看完整清单。` : ""}${missingPlan ? `\n计划未装入，请 list_world_agendas(${JSON.stringify({ world_id: world.id })})。` : ""}` : "";
  };
  // The full values and evidence are available through same-snapshot paging.
  // Keep this reminder small enough for a low-budget handoff.
  let pendingCount = 0;
  const designHints: string[] = [];
  const designLimit = Math.min(200, Math.floor(budget * .08));
  let hintCost = 0;
  for (const entry of ranked(world.entries.filter(entry => entry.designFields?.length))) {
    for (const field of entry.designFields!) {
      if (field.status !== "pending") continue;
      pendingCount++;
      if (designHints.length >= 8) continue;
      const hint = safe(JSON.stringify([entry.title, field.field]));
      const cost = tokens(hint + "\n");
      if (hintCost + cost <= designLimit) {
        designHints.push(hint);
        hintCost += cost;
      }
    }
  }
  const designText = pendingCount ? [
    `## 待定设计（${pendingCount}项，尚未确认）`, ...designHints,
    "涉及待定项时用inspect_world_design同快照查看原文与候选值，按授权补全。",
  ].join("\n") : "";
  while (included.length && tokens([hard, format(included), designText, footer()].filter(Boolean).join("\n\n")) > budget) omitted.push(included.pop()!);
  const text = [hard, format(included), designText, footer()].filter(Boolean).join("\n\n");
  const playerText = [hardPlayer, format(included, true)].filter(Boolean).join("\n\n");
  const includedSet = new Set(included);
  const selectedStates = [...protagonistStates, ...included.flatMap((item) => item.state ? [item.state] : [])];
  const requiredIds = [...new Set([...rulePrompt.source_entry_ids, ...(protagonist ? [ref(world.id, protagonist.id)] : []), ...coreEntries.map((entry) => ref(world.id, entry.id))])];
  const includedIds = [...new Set([...(rulePrompt.complete ? rulePrompt.source_entry_ids : []), ...(protagonist ? [ref(world.id, protagonist.id)] : []), ...included.flatMap((item) => item.id?.startsWith("entry:") ? [item.id] : [])])];
  const includedRefs = new Set([`world:${world.id}`, ...includedIds, ...included.flatMap((item) => item.id ? [item.id] : [])]);
  const omittedIds = [...new Set([...omitted.flatMap((item) => item.id ? [item.id] : []), ...relatedCandidates.slice(12).map((entry) => ref(world.id, entry.id))])].filter((id) => !includedRefs.has(id));
  const truncatedIds = [...clipped].filter((id) => includedRefs.has(id));
  const references = [...new Set([...sealedIds, ...truncatedIds, ...omittedIds])];
  const itemTitle = (item: ContextItem) => item.id?.startsWith("entry:") ? entryByRef.get(item.id!)?.title ?? item.id : item.state ? `${item.state.subject} · ${item.state.field}` : item.text.split("\n")[0].replace(/^[-# ]+/, "").slice(0, 120);
  const selection = [
    ...world.entries.filter((entry) => entry.type === "规则").map((entry) => ({ id: ref(world.id, entry.id), title: entry.title, layer: "RULE_PROMPT", reason: "规则独立读取；仅现行条款入包", status: rulePrompt.source_entry_ids.includes(ref(world.id, entry.id)) ? rulePrompt.complete ? "included" : "excerpt" : "inactive", visibility: "gm_only", estimated_tokens: 0 })),
    ...(protagonist ? [{ id: ref(world.id, protagonist.id), title: protagonist.title, layer: "A AUTHORITATIVE_HEAD", reason: "当前主角身份固定载入", status: clipped.has(ref(world.id, protagonist.id)) ? "excerpt" : "included", visibility: protagonist.visibility ?? "public", estimated_tokens: tokens(render(protagonist, Math.min(2400, Math.max(300, Math.floor(budget * .15))))) }] : []),
    ...optional.map((item) => ({ id: item.id ?? null, title: itemTitle(item), layer: item.layer, reason: includedSet.has(item) ? item.reason : `${item.reason}；预算不足`, status: includedSet.has(item) ? item.id && clipped.has(item.id) ? "excerpt" : "included" : "omitted", visibility: item.player === undefined ? "gm_only" : "public", estimated_tokens: tokens(item.text) })),
    ...relatedCandidates.slice(12).map((entry) => ({ id: ref(world.id, entry.id), title: entry.title, layer: "B ACTIVE_CONTEXT", reason: "相关候选超过 12 项上限", status: "omitted", visibility: entry.visibility ?? "public", estimated_tokens: 0 })),
    ...world.entries.filter((entry) => entry.type !== "规则" && entry.readConditions && !conditionResults.get(entry.id)!.matched).map((entry) => ({ id: ref(world.id, entry.id), title: entry.title, layer: "CONDITION_CHECK", reason: "登记的组合读取条件未满足", status: "omitted", visibility: entry.visibility ?? "public", estimated_tokens: 0 })),
  ];
  const mustRead = new Set([...relatedCandidates.slice(12).filter((entry) => criticalEntries.has(ref(world.id, entry.id))).map((entry) => ref(world.id, entry.id)), ...requiredIds.filter((id) => clipped.has(id)), ...optional.filter((item) => item.id &&
    (item.layer === "A CORE_FACTS" || item.layer === "E POLICY_PACK" || item.layer === "D GM_HIDDEN" || criticalEntries.has(item.id!) || !!item.state && relevantStates.includes(item.state)) &&
    (!includedSet.has(item) || clipped.has(item.id))).flatMap((item) => item.id ? [item.id] : [])]);
  const readBeforePlay: Array<{ tool: string; arguments: Record<string, string>; reason: string }> = [...mustRead].map((id) => ({ tool: "fetch", arguments: { id }, reason: id.startsWith("state:") ? "相关当前状态未装入" : "本轮必需事实或相关暗档尚未读全；已读同版本可复用" }));
  const missingPlans = omitted.some((item) => item.reason === "相关实体进行中的计划");
  if (missingPlans) readBeforePlay.push({ tool: "list_world_agendas", arguments: { world_id: world.id }, reason: "相关计划因预算未装入" });
  for (const request of readBeforePlay) { request.arguments.expected_checkpoint_id = head.id; request.arguments.expected_branch_id = branch.id; if (readVersion) request.arguments.expected_read_version = readVersion; }
  const layerUsage = [...new Set(included.map((item) => item.layer))].map((layer) => ({ layer, item_count: included.filter((item) => item.layer === layer).length, estimated_tokens: tokens(format(included.filter((item) => item.layer === layer))) }));
  const factManifest = [...factSelection].map(([id, facts]) => ({ entry_id: id, facts: facts.map((fact) => includedRefs.has(ref(world.id, id)) ? fact : { ...fact, status: "omitted", reason: "所属条目因预算未装入" }) }));
  const continuityCandidates = ranked(world.entries.filter((entry) => includedIds.includes(ref(world.id, entry.id)) && entry.id !== protagonist?.id && (mentions(entry) || associated(entry) || triggered(entry)))).slice(0, 16);
  const scopeTerms = [...new Set(world.entries.filter((entry) => includedIds.includes(ref(world.id, entry.id))).flatMap((entry) => [...(entry.appliesTo ?? []), ...(entry.atomicFacts ?? []).slice(entry.activeFactsStart ?? 0).flatMap((fact) => fact.appliesTo)]).filter((scope) => matches(scope)))].slice(0, 12);
  const followup = offscreenFollowup(library, world);
  const visibleSessions = new Map(library.sessions.filter(s => s.worldId === world.id).map(s => [s.id, s]));
  const eventStates = new Map<string, { event_id: string; source_session_id: string; status: string }>();
  for (const id of head.sessionIds) for (const event of visibleSessions.get(id)?.storyEvents ?? []) eventStates.set(event.event_id, { event_id: event.event_id, source_session_id: id, status: event.status });
  const ongoing = [...eventStates.values()].filter(e => e.status === "ongoing");
  return {
    ...(ongoing.length ? { active_story_events: { count: ongoing.length, events: ongoing.slice(-8), instruction: "同一事件沿用event_id；已存阶段事实不重复创建，待选择仍由玩家决定。完整经过按source_session_id读取。" } } : {}),
    [ENTRY_RENDER_BLOCKS]: renderedBlocks,
    [ENTRY_FACT_READS]: factReads,
    pending_design: {count:pendingCount,shown:designHints.length},
    rule_prompt: rulePrompt,
    continuation: head.continuation ?? null,
    ...(followup ? { offscreen_followup: { ...followup, next_call: { ...followup.next_call, arguments: { ...followup.next_call.arguments, expected_checkpoint_id: head.id, expected_branch_id: branch.id, ...(readVersion ? { expected_read_version: readVersion } : {}) } } } } : {}),
    reply_contract: { required: true, checker: "validate_turn", instruction: "按现行规则自检；关键节点/可计算约束用checker，event与rule_prompt.check_events按真实节点匹配。只处理违规和待语义复核ID，不重抄规则。continuation待选项不替玩家作答，next_beat是计划，discussed_only未发生。" },
    world_id: world.id, branch_id: world.activeBranchId ?? null, head_checkpoint_id: head.id, ...(readVersion ? { source_read_version: readVersion } : {}),
    session_bootstrap: { version: APP_VERSION, source: "cloud_world_settings", mode: savePolicy.mode, instruction: sessionInstruction, required_prompt: "rule_prompt", rule_read_tool: "read_world_rules", rule_write_tool: "save_world_rules", change_mode: { tool: "set_world_save_policy", arguments: {world_id:world.id}, modes:["smart","manual"] } },
    save_workflow: {
      autosave: { stage_tool: "stage_story_turn", prepare_tool: "prepare_autosave", source_is_canon: false, instruction: "smart每个有效剧情回合先暂存原文，仅明确事件结果/关键状态变化后整理入正史；不存闲聊或用户说别存的内容。新窗口按pending_autosave恢复；本批别存用其autosave引用+do_not_save取消。未送达工具的对话不能找回。" },
      policy:savePolicy, change_mode: {tool:"set_world_save_policy", arguments:{world_id:world.id}, modes:["smart","manual"]}, draft_tools: ["inspect_story_drafts", "revise_story_draft", "save_story_draft"],
      version: APP_VERSION, default_tool: "save_story_update", manual_review_tool: "review_story_update",
      expected_arguments: { world_id: world.id, expected_checkpoint_id: head.id, expected_branch_id: branch.id, ...(readVersion ? { expected_read_version: readVersion } : {}) },
      instruction: "按policy.mode保存；原样用expected_arguments和固定mutation_id。natural_boundary附boundary原文结果，batch不再触发保存。仅saved/already_saved且verified=true成功；备份文件不能冒充存档。needs_review按diagnostics/草稿修正，超时先inspect_commit_status。prepare_story_update只读；ready_to_save按next_call，仅预览不写。成功静默，不重复申请已有授权。",
    },
    authoritative_head: { branch_id: branch.id, checkpoint_id: head.id, clock: head.clock ?? world.clock ?? null, current_scene: head.currentScene, protagonist_id: protagonist?.id ?? null, active_entity_ids: activeEntities.map((entry) => entry.id), open_threads: head.openThreads },
    story_reminders: reminders,
    memory_maintenance: { archived_entry_count: archived.size, policy: "已结束事件按需读摘要；直接提及或 fetch 可读原记录。核心设定、未完线索及状态账本不压缩覆盖。", inspect_tool: "inspect_memory_maintenance" },
    chapter_guidance_ref: world.chapterGuidance ? { id:`chapter:${world.id}:current`,version:world.chapterGuidance.version,revision_id:world.chapterGuidance.revisionId,visibility:"gm_only",kind:"planning" } : null,
    scene_continuity: { status: continuityState.status, cursor: { world_id: worldId, branch_id: branch.id, checkpoint_id: head.id, read_version: readVersion ?? "", entry_ids: continuityCandidates.map((entry) => entry.id), scope_terms: scopeTerms }, note: "短回复自动沿用此 cursor；仅检索上下文，不是人物在场或已发生事件。无效时从 HEAD 重建。" },
    condition_checks: world.entries.filter((entry) => entry.readConditions).map((entry) => ({ entry_id: entry.id, ...conditionResults.get(entry.id)! })),
    fact_selection: factManifest,
    consistency_warnings: warnings, hard_pin_over_budget: tokens(text) > budget,
    required_ids: requiredIds, related_ids: includedIds.filter((id) => !requiredIds.includes(id)),
    gm_only_ids: [...new Set(included.filter((item) => item.layer === "D GM_HIDDEN").flatMap((item) => item.id ? [item.id] : []))],
    omitted_ids: omittedIds, truncated_ids: truncatedIds, sealed_reference_ids: [...new Set([...sealedIds, ...rulePrompt.blocked_entry_ids])],
    state: selectedStates, omitted_state_count: states.length - selectedStates.length, current_scene: head.currentScene, open_threads: head.openThreads,
    context_manifest: { selection, layer_usage: [{ layer: "A AUTHORITATIVE_HEAD", item_count: 1, estimated_tokens: tokens(hard) }, ...layerUsage, ...(footer() ? [{ layer: "F READ_BEFORE_PLAY", item_count: 1, estimated_tokens: tokens(footer()) }] : [])], read_before_play: readBeforePlay, reference_versions: references.map((id) => ({ id, updated_at: id.startsWith("entry:") ? entryByRef.get(id)?.updatedAt ?? null : null })), missing_plan_context: missingPlans, missing_plan_ids: omitted.flatMap((item) => item.agendaId ? [item.agendaId] : []), token_estimate_method: "CJK 字符与其他字符启发式估算，非模型 tokenizer", included_entry_ids: includedIds, reference_ids: references, omitted_entry_count: omittedIds.filter((id) => id.startsWith("entry:")).length, omitted_item_count: omitted.length + relatedCandidates.slice(12).length, omitted_state_count: states.length - selectedStates.length },
    over_budget: tokens(text) > budget || omitted.length > 0 || omittedIds.length > 0 || truncatedIds.length > 0,
    estimated_tokens: tokens(text), player_estimated_tokens: tokens(playerText), budget_tokens: budget, text, player_text: playerText,
  };
}
