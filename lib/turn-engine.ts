import { createKnowledgeResolver, characterSecrets } from "./character-knowledge";
import { currentState, effectiveCertainty, effectiveMemoryTier, stateIdentity, type ExtractedChange, type LibraryData, type StateEvent, type World, type WorldEntry } from "./worldbook";
import { compileRuntimeContext } from "./runtime-compiler";
import type { SceneContinuity } from "./scene-continuity";

export type TurnWarning = { kind: "state" | "evidence" | "certainty" | "classification" | "knowledge"; message: string; evidence: string };

export function entryTier(entry: WorldEntry): "low" | "medium" | "high" {
  return effectiveMemoryTier(entry);
}

export function compileTurnPack(library: LibraryData, worldId: string, playerAction: string, budget = 16000, readVersion?: string, continuity?: SceneContinuity) {
  return compileRuntimeContext(library, worldId, playerAction, budget, readVersion, continuity);
}

export const knownSecretsFor = characterSecrets;

export function validateKnowledgeLeaks(world: World, proposedText: string): TurnWarning[] {
  const warnings: TurnWarning[] = [];
  const resolver = createKnowledgeResolver(world);
  const lines = proposedText.split(/\r?\n/);
  for (const entry of world.entries) {
    const facts = [...(entry.secretFacts ?? []), ...(entry.visibility === "gm_only" && entry.content
      ? [{ text: entry.content, knownBy: entry.knownBy ?? [], sourceEvidence: entry.sourceEvidence ?? "" }] : [])];
    for (const fact of facts) {
      const phrases = fact.text.split(/[。；;\n]/).map((part) => part.trim()).filter((part) => part.length >= 5 && part.length <= 100);
      for (const line of lines) {
        const leaked = phrases.find((phrase) => line.includes(phrase));
        if (!leaked) continue;
        const speaker = line.match(/^\s*([^：:\n]{1,40})[：:]/)?.[1]?.trim();
        if (speaker && resolver.knows(speaker, fact.knownBy)) continue;
        warnings.push({ kind: "knowledge", message: speaker
          ? `${speaker}提到了“${entry.title}”的 GM 暗档，但知情者名单没有此人；若这是有意揭示，请先更新知情范围。`
          : `叙述中出现“${entry.title}”的 GM 暗档；请确认玩家此时是否真的获知。`, evidence: leaked.slice(0, 120) });
        break;
      }
    }
  }
  for (const state of currentState(world).filter((item) => item.visibility === "gm_only" && item.to.length >= 4)) {
    for (const line of lines) {
      if (!line.includes(state.subject) || !line.includes(state.to)) continue;
      const speaker = line.match(/^\s*([^：:\n]{1,40})[：:]/)?.[1]?.trim();
      if (speaker && resolver.knows(speaker, state.knownBy ?? [])) continue;
      warnings.push({ kind: "knowledge", message: `${state.subject}的${state.field}是 GM 暗档，请核对叙述者或${speaker ?? "玩家"}是否已获知。`, evidence: `${state.subject}：${state.to}` });
      break;
    }
  }
  return warnings;
}

export function validateStateChanges(world: World, changes: Array<{ subject_id?: string; subject: string; field: string; from?: string; to: string; evidence: string }>): TurnWarning[] {
  const known = new Map<string, StateEvent>();
  for (const state of currentState(world)) {
    known.set(stateIdentity(state), state);
    known.set(stateIdentity({ subject: state.subject, field: state.field }), state);
  }
  const warnings: TurnWarning[] = [];
  for (const change of changes) {
    const matchedEntry = change.subject_id ? world.entries.find((entry) => entry.id === change.subject_id) : world.entries.find((entry) => [entry.title, ...(entry.aliases ?? [])].some((name) => name.normalize("NFKC").trim().toLocaleLowerCase() === change.subject.normalize("NFKC").trim().toLocaleLowerCase()));
    const key = stateIdentity({ ...change, subject_id: change.subject_id ?? matchedEntry?.id });
    const nameKey = stateIdentity({ subject: change.subject, field: change.field });
    const previous = known.get(key) ?? known.get(nameKey);
    if (previous && change.from && previous.to !== change.from) warnings.push({
      kind: "state", message: `${change.subject}的${change.field}当前是“${previous.to}”，提议却从“${change.from}”开始。`,
      evidence: previous.evidence,
    });
    if (previous && previous.to === change.to) warnings.push({
      kind: "state", message: `${change.subject}的${change.field}已经是“${change.to}”，无需重复改变。`,
      evidence: previous.evidence,
    });
    known.set(key, { ...(previous ?? {}), ...change, from: previous?.to ?? change.from ?? "未记录" } as StateEvent);
    known.set(nameKey, { ...(previous ?? {}), ...change, from: previous?.to ?? change.from ?? "未记录" } as StateEvent);
  }
  return warnings;
}

export function validateStoryDraft(world: World, rawText: string, changes: ExtractedChange[]): TurnWarning[] {
  const warnings = validateStateChanges(world, changes.flatMap((change) => change.state_changes ?? []));
  for (const change of changes) {
    const missing = [
      !change.certainty ? "确定程度→争议（不会写入状态账本）" : "",
    ].filter(Boolean);
    if (missing.length) warnings.push({
      kind: "classification",
      message: `“${change.title}”缺少分类字段，审核卡已采用安全默认值：${missing.join("；")}。`,
      evidence: change.evidence,
    });
    if (change.evidence && evidenceMatch(rawText, change.evidence).quality === "missing") warnings.push({
      kind: "evidence", message: `“${change.title}”的证据摘录未在原文中找到，请人工核对。`, evidence: change.evidence,
    });
    if ((!change.certainty || change.certainty === "claim" || change.certainty === "inference" || change.certainty === "disputed") && change.state_changes?.length) warnings.push({
      kind: "certainty", message: `“${change.title}”尚未确认为客观事实，状态变化不会写入当前账本。`, evidence: change.evidence,
    });
  }
  return warnings;
}

function normalizedEvidence(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

function bigrams(value: string): Set<string> {
  const result = new Set<string>();
  for (let index = 0; index < value.length - 1; index += 1) result.add(value.slice(index, index + 2));
  return result;
}

export function evidenceMatch(rawText: string, evidence: string): { quality: "exact" | "normalized" | "approximate" | "missing"; score: number } {
  if (!evidence) return { quality: "missing", score: 0 };
  if (rawText.includes(evidence)) return { quality: "exact", score: 1 };
  const raw = normalizedEvidence(rawText);
  const sample = normalizedEvidence(evidence);
  if (sample.length >= 4 && raw.includes(sample)) return { quality: "normalized", score: 1 };
  const quoted = [...evidence.matchAll(/[“「『"']([^”」』"']{3,})[”」』"']/g)].map((match) => normalizedEvidence(match[1]));
  if (quoted.some((part) => part.length >= 3 && raw.includes(part))) return { quality: "approximate", score: .9 };
  const clauses = evidence.split(/[，。；：,.!?！？;:\n]/).map(normalizedEvidence).filter((part) => part.length >= 4);
  if (clauses.some((part) => raw.includes(part))) return { quality: "approximate", score: .78 };
  const sourcePairs = bigrams(raw);
  const samplePairs = bigrams(sample);
  if (!samplePairs.size) return { quality: "missing", score: 0 };
  let overlap = 0;
  for (const pair of samplePairs) if (sourcePairs.has(pair)) overlap += 1;
  const score = overlap / samplePairs.size;
  return { quality: score >= .68 ? "approximate" : "missing", score };
}
