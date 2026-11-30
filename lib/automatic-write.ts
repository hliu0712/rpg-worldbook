import { activeCheckpoint, currentState, hasCurrentFacts, type World, type StoryUpdate, type ExtractedChange } from "./worldbook";
import { matchEntity } from "./memory-integrity";
import { evidenceMatch, validateKnowledgeLeaks, validateStoryDraft } from "./turn-engine";
import { validateRuleControl } from "./rule-lifecycle";
import { checkContinuation } from "./continuation-state";

const key = (text: string) => text.normalize("NFKC").toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
const sameList = (a: string[] = [], b: string[] = []) => JSON.stringify(a.map(key).sort()) === JSON.stringify(b.map(key).sort());
export type SaveIssue = { code: string; path: string; message: string };

// Short numeric values must be bounded tokens in their own evidence. A podium
// count of 3 is valid; a 3 found inside 137, -3 or 3.5 is not that count.
function stateValueSupported(source: string, value: string, evidence: string) {
  const trimmed = value.trim().normalize("NFKC");
  if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
    return [...evidence.normalize("NFKC").matchAll(/[+\-−]?\d+(?:[.,]\d+)*(?:[%％])?/g)].some((match) => match[0] === trimmed);
  }
  return supported(source, value);
}

const supported = (source: string, text: string) => text.trim().length >= 2 && ["exact", "normalized"].includes(evidenceMatch(source, text).quality);

// Structural and literal-evidence review, not a second model and not a claim
// to understand every semantic contradiction. Never rewrite uncertain facts
// as confirmed, grant knowledge, correct history or remove threads implicitly.
export function automaticStoryReview(world: World, update: StoryUpdate) {
  const reasons: string[] = [], issues: SaveIssue[] = [], head = activeCheckpoint(world)!;
  const reject = (code: string, path: string, message: string) => { reasons.push(message); issues.push({ code, path, message }); };
  const states = currentState(world), seen = new Set<string>(), targets = new Map<string, ExtractedChange>();
  if (update.continuation !== undefined) {
    try { checkContinuation(update.continuation, update.raw_text); }
    catch (error) { reject("CONTINUATION_SOURCE_MISMATCH", "continuation", (error as Error).message); }
  }
  let skippedFacts = 0, skippedStates = 0;
  if (update.chapter_guidance) reject("CHAPTER_REVIEW_REQUIRED", "chapter_guidance", "章节框架调整需单独确认");
  if (update.current_scene !== head.currentScene && !supported(update.raw_text, update.current_scene)) reject("SCENE_SOURCE_MISMATCH", "current_scene", "新场景未在本次原文中定位");
  const threads = update.open_threads ?? head.openThreads;
  if (head.openThreads.some((thread) => !threads.includes(thread))) reject("THREAD_REMOVAL_REVIEW", "open_threads", "结束或删除已有线索需核对结果");
  if (threads.some((thread) => !head.openThreads.includes(thread) && !supported(update.raw_text, thread))) reject("THREAD_SOURCE_MISMATCH", "open_threads", "新增线索缺少直接原文依据");
  const changes: ExtractedChange[] = update.changes.map((change, index) => {
    const path = `changes[${index}]`;
    const match = matchEntity(world, change), entry = match.target;
    if (change.rule_control) {
      if (change.rule_control.operation === "replace" && !change.facts.length) reject("RULE_REPLACE_EMPTY", `${path}.facts`, "完整替换需要新的规则正文，不能把空事实当作规则");
      try { validateRuleControl(world, entry, change.rule_control); }
      catch (error) { reject("RULE_CONTROL_INVALID", `${path}.rule_control`, (error as Error).message); }
      if (entry && change.rule_control.operation === "replace" && (entry.visibility ?? "public") !== (change.visibility ?? "public")) reject("RULE_VISIBILITY_REVIEW", `${path}.visibility`, "规则替换不能隐式改变公开或暗档边界");
    }
    const targetKey = entry?.id ?? `${change.type}:${key(change.title)}`;
    const previous = targets.get(targetKey);
    if (previous && !mergeCompatible(previous, change)) reject("ENTITY_BATCH_INCOMPATIBLE", path, `“${change.title}”同批多项指向同一实体，但确定程度、证据或知情边界不兼容，请核对后再整理`);
    targets.set(targetKey, previous && mergeCompatible(previous, change) ? { ...previous, facts: [...previous.facts, ...change.facts], state_changes: [...(previous.state_changes ?? []), ...(change.state_changes ?? [])] } : previous ?? change);
    if (match.ambiguous || !entry && match.candidates.length) reject("ENTITY_AMBIGUOUS", `${path}.target_id`, `“${change.title}”存在重名或身份候选`);
    if (change.action === "update" && !entry) reject("ENTITY_TARGET_MISSING", `${path}.target_id`, `“${change.title}”没有唯一的更新目标`);
    if (change.action === "conflict" || change.conflict_kind && change.conflict_kind !== "state_transition") reject("CONFLICT_REVIEW_REQUIRED", `${path}.conflict_kind`, `“${change.title}”需核对设定冲突或修正`);
    if (change.confidence !== "high") reject("CONFIDENCE_REVIEW_REQUIRED", `${path}.confidence`, `“${change.title}”的提取或确定程度不足`);
    if (!["confirmed", "claim"].includes(change.certainty ?? "")) reject("CERTAINTY_REVIEW_REQUIRED", `${path}.certainty`, `“${change.title}”的提取或确定程度不足`);
    const sourceMessage = `“${change.title}”的事实或证据不是可定位的原文摘录`;
    if (!supported(update.raw_text, change.evidence)) reject("EVIDENCE_SOURCE_MISMATCH", `${path}.evidence`, sourceMessage);
    change.facts.forEach((fact, factIndex) => {
      if (!supported(update.raw_text, fact)) reject("FACT_SOURCE_MISMATCH", `${path}.facts[${factIndex}]`, sourceMessage);
    });
    if (change.certainty === "claim" && change.state_changes?.length) reject("CLAIM_STATE_FORBIDDEN", `${path}.state_changes`, `“${change.title}”的角色声称不能改变当前状态`);
    if (change.read_conditions && JSON.stringify(change.read_conditions) !== JSON.stringify(entry?.readConditions)) reject("READ_CONDITION_REVIEW", `${path}.read_conditions`, `“${change.title}”的读取条件调整需单独确认`);
    if ((change.aliases ?? []).some((alias) => !(entry?.aliases ?? []).includes(alias) && !supported(update.raw_text, alias))) reject("ALIAS_SOURCE_MISMATCH", `${path}.aliases`, `“${change.title}”的新别名缺少直接依据`);
    if (change.visibility === "gm_only" && entry?.secretFacts?.some((fact) => change.facts.some((text) => key(text) === key(fact.text)) && !sameList(fact.knownBy, change.known_by))) reject("KNOWLEDGE_REVIEW_REQUIRED", `${path}.known_by`, `“${change.title}”的既有秘密知情范围变更需核对`);
    const facts = change.facts.filter((text) => {
      const identity = JSON.stringify([entry?.id ?? `${change.type}:${change.title}`, key(text), change.certainty, change.visibility, change.memory_kind, [...(change.known_by ?? [])].sort(), [...(change.applies_to ?? [])].sort()]);
      const duplicate = seen.has(identity) || (change.visibility === "gm_only"
        ? entry?.secretFacts?.some((fact) => key(fact.text) === key(text) && fact.certainty === change.certainty && sameList(fact.knownBy, change.known_by) && sameList(entry.appliesTo, change.applies_to))
        : entry && hasCurrentFacts(entry) && entry.atomicFacts!.slice(entry.activeFactsStart ?? 0).some((fact) => key(fact.text) === key(text) && fact.certainty === change.certainty && fact.memoryKind === change.memory_kind && sameList(fact.knownBy, change.known_by) && sameList(fact.appliesTo, change.applies_to)));
      seen.add(identity);
      if (duplicate) skippedFacts++;
      return !duplicate;
    });
    const state_changes = (change.state_changes ?? []).filter((state, stateIndex) => {
      if (!supported(update.raw_text, state.evidence)) reject("STATE_EVIDENCE_MISMATCH", `${path}.state_changes[${stateIndex}].evidence`, `“${change.title}”的状态值缺少直接依据`);
      if (!stateValueSupported(update.raw_text, state.to, state.evidence)) reject("STATE_VALUE_MISMATCH", `${path}.state_changes[${stateIndex}].to`, `“${change.title}”的状态值缺少直接依据`);
      const current = states.find((item) => (state.subject_id ? item.subjectId === state.subject_id : key(item.subject) === key(state.subject)) && key(item.field) === key(state.field));
      // A changed visibility/knowledge boundary requires a reviewed update,
      // even if the current value would otherwise make it a duplicate.
      if (current && current.to === state.to && (current.visibility ?? "public") === (change.visibility ?? "public") && sameList(current.knownBy, change.known_by)) { skippedStates++; return false; }
      return true;
    });
    return { ...change, facts: change.rule_control?.operation === "replace" ? change.facts : facts, state_changes };
  }).filter((change) => change.facts.length || change.state_changes?.length || change.rule_control);
  for (const warning of validateStoryDraft(world, update.raw_text, changes)) reject(`VALIDATION_${warning.kind.toUpperCase()}`, "changes", warning.message);
  const publicText = changes.filter((change) => change.visibility !== "gm_only").flatMap((change) => change.facts).join("\n");
  for (const warning of validateKnowledgeLeaks(world, publicText)) reject("KNOWLEDGE_LEAK", "changes", warning.message);
  const merged = mergeChanges(world, changes);
  const contextChanged = update.current_scene !== head.currentScene || JSON.stringify(threads) !== JSON.stringify(head.openThreads) || !!update.thread_notes?.length || update.continuation !== undefined && JSON.stringify(update.continuation) !== JSON.stringify(head.continuation ?? {});
  return { changes: merged, merged_changes: changes.length - merged.length, diagnostics: { issues: issues.slice(0, 24), total: issues.length, truncated: issues.length > 24 }, reasons: [...new Set(reasons)].slice(0, 12), skipped_facts: skippedFacts, skipped_states: skippedStates, no_changes: !changes.length && !contextChanged && !update.chapter_guidance };
}

// Merge only interchangeable cards with the SAME proven evidence and policy
// boundaries. Never merge separate knowledge scopes or repeated state fields.
function mergeCompatible(a: ExtractedChange, b: ExtractedChange) {
  const policy = (c: ExtractedChange) => JSON.stringify([c.rule_control, c.type, c.action, c.subtitle, c.certainty, c.confidence, c.visibility, c.memory_kind, c.conflict_kind, c.evidence, [...(c.known_by ?? [])].sort(), [...(c.applies_to ?? [])].sort(), c.read_conditions ?? null]);
  const stateKeys = new Set((a.state_changes ?? []).map((state) => `${state.subject_id ?? state.subject}:${state.field}`));
  return policy(a) === policy(b) && a.facts.length + b.facts.length <= 30 &&
    (a.state_changes?.length ?? 0) + (b.state_changes?.length ?? 0) <= 20 &&
    !(b.state_changes ?? []).some((state) => stateKeys.has(`${state.subject_id ?? state.subject}:${state.field}`));
}

function mergeChanges(world: World, changes: ExtractedChange[]) {
  const result: ExtractedChange[] = [], targets = new Map<string, ExtractedChange>();
  for (const change of changes) {
    const target = matchEntity(world, change).target;
    const id = target?.id ?? `${change.type}:${key(change.title)}`;
    const previous = targets.get(id);
    if (!previous || !mergeCompatible(previous, change)) { const copy = { ...change }; result.push(copy); targets.set(id, copy); continue; }
    previous.facts = [...new Set([...previous.facts, ...change.facts])];
    previous.state_changes = [...(previous.state_changes ?? []), ...(change.state_changes ?? [])];
    previous.tags = [...new Set([...(previous.tags ?? []), ...(change.tags ?? [])])].slice(0, 24);
    previous.related_entity_ids = [...new Set([...(previous.related_entity_ids ?? []), ...(change.related_entity_ids ?? [])])].slice(0, 12);
    previous.aliases = [...new Set([...(previous.aliases ?? []), ...(change.aliases ?? [])])].slice(0, 20);
    const rank = { auto: 0, low: 1, medium: 2, high: 3 };
    if (rank[change.tier ?? "auto"] > rank[previous.tier ?? "auto"]) { previous.tier = change.tier; previous.classification_reason = change.classification_reason; }
  }
  return result;
}
