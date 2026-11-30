import { hasCurrentFacts, type AtomicFact, type WorldEntry } from "./worldbook";
import { groupEquivalentFacts } from "./memory-maintenance";

const norm = (text: string) => text.normalize("NFKC").toLocaleLowerCase();

// A read projection, never a rewritten authority. Current state is rendered
// separately from the ledger; a correction is not permission to erase history.
export function selectEntryFacts(entry: WorldEntry, context: string, action: string, coreOnly: boolean, activeIds: Set<string>) {
  if (!hasCurrentFacts(entry)) return null;
  const haystack = norm(context), immediate = norm(action);
  const matches = (value: string, source = haystack) => norm(value).length >= 2 && source.includes(norm(value));
  const words = [...new Set((norm(action).match(/[\p{L}\p{N}]+/gu) ?? []).flatMap((word) => word.length > 2 ? Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2)) : [word]))];
  const candidates = entry.atomicFacts!.slice(entry.activeFactsStart ?? 0);
  const score = (fact: AtomicFact) => (fact.tier === "high" && fact.certainty === "confirmed" ? 100 : 0)
    + (fact.appliesTo.some((scope) => matches(scope, immediate)) ? 30 : 0)
    + (words.some((word) => norm(fact.text).includes(word)) ? 20 : 0)
    + (fact.relatedEntityIds.some((id) => activeIds.has(id)) ? 10 : 0);
  const selected = candidates.filter((fact) => !(fact.memoryKind === "state" && fact.ledgerBacked) && (!fact.appliesTo.length || fact.appliesTo.some((scope) => matches(scope)))
    && (!coreOnly || fact.tier === "high" && fact.certainty === "confirmed"));
  selected.sort((a, b) => score(b) - score(a) || b.createdAt.localeCompare(a.createdAt));
  const groups = groupEquivalentFacts(selected);
  const facts = groups.map((group) => group[0]);
  const representatives = new Map(groups.flatMap((group) => group.map((fact) => [fact.id, group[0].id] as const)));
  return { facts, candidates, representatives, legacy: entry.content.slice(0, entry.legacyContentLength ?? 0) };
}
