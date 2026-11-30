import type { characterSecrets } from "./character-knowledge";

type Fact = ReturnType<typeof characterSecrets>[number];
export type FactReference = { entry_id: string; fact_id: string };
export type KnowledgePageOptions = { offset_facts: number; offset_chars: number; limit: number; max_chars: number; exclude_fact_refs: FactReference[] };
const referenceKey = (fact: FactReference) => JSON.stringify([fact.entry_id, fact.fact_id]);
const encoded = /(?:data:[^;,\s]+;base64,)?[A-Za-z0-9+/]{512,}={0,2}/;

// Paginate authorized facts, never permissions. Chunking is an excerpt, not a
// summary; certainty and stable references accompany every fragment.
export function pageCharacterKnowledge(all: Fact[], options: KnowledgePageOptions) {
  const excluded = new Set(options.exclude_fact_refs.map(referenceKey));
  const facts = all.filter((fact) => !excluded.has(referenceKey(fact)));
  const start = options.offset_facts;
  if (start > facts.length || (options.offset_chars > 0 && (!facts[start] || options.offset_chars >= facts[start].fact.length))) {
    return { status: "invalid_cursor" as const, requires_refresh: true, message: "知情材料游标不在当前列表内，请重新接档；没有返回秘密正文。" };
  }
  const known: (Fact & { start_char: number; full_char_count: number; truncated: boolean; blocked_content: boolean })[] = [];
  const blocked: FactReference[] = [];
  let cursor = start, offset = options.offset_chars, remaining = options.max_chars;
  while (cursor < facts.length && known.length < options.limit && remaining > 0) {
    const fact = facts[cursor];
    if (encoded.test(fact.fact)) {
      const marker = "[编码封存材料未展开；需要核对可读来源，不能视为已读全]";
      if (remaining < marker.length) break;
      known.push({ ...fact, fact: marker, start_char: 0, full_char_count: fact.fact.length, truncated: false, blocked_content: true });
      blocked.push({ entry_id: fact.entry_id, fact_id: fact.fact_id });
      remaining -= marker.length; cursor++; offset = 0;
      continue;
    }
    const end = Math.min(fact.fact.length, offset + remaining);
    const body = fact.fact.slice(offset, end);
    known.push({ ...fact, fact: body, start_char: offset, full_char_count: fact.fact.length, truncated: end < fact.fact.length, blocked_content: false });
    remaining -= body.length;
    if (end < fact.fact.length) { offset = end; break; }
    cursor++; offset = 0;
  }
  return { status: "ok" as const, known_secrets: known, total_known: all.length, matching_facts: facts.length,
    excluded_count: all.length - facts.length, returned_chars: options.max_chars - remaining, blocked_fact_refs: blocked,
    pagination_complete: cursor >= facts.length,
    next_cursor: cursor < facts.length ? { offset_facts: cursor, offset_chars: offset } : null };
}
