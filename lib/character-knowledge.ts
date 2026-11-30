import { currentState, effectiveCertainty, type World } from "./worldbook";

const key = (text: string) => text.normalize("NFKC").trim().toLocaleLowerCase();
export function characterIdentity(world: World, query: string) {
  const prefix = `entry:${world.id}:`;
  const id = query.startsWith(prefix) ? query.slice(prefix.length) : query;
  const exact = world.entries.find((entry) => entry.id === id);
  const candidates = exact ? [exact] : world.entries.filter((entry) => [entry.title, ...(entry.aliases ?? [])].some((name) => key(name) === key(query)));
  return { status: candidates.length > 1 ? "ambiguous" : candidates.length ? "resolved" : "name_only", candidates };
}

// Request-local only: never reuse an identity index across edits, rewinds or
// different worlds. Keep duplicate names ambiguous rather than last-write-wins.
export function createKnowledgeResolver(world: World) {
  const byId = new Map<string, World["entries"][number]>();
  const byName = new Map<string, World["entries"]>();
  const cached = new Map<string, ReturnType<typeof characterIdentity>>();
  const prefix = `entry:${world.id}:`;
  for (const entry of world.entries) {
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
    for (const name of new Set([entry.title, ...(entry.aliases ?? [])].map(key))) {
      const candidates = byName.get(name);
      if (candidates) candidates.push(entry); else byName.set(name, [entry]);
    }
  }
  const identity = (query: string) => {
    const previous = cached.get(query);
    if (previous) return previous;
    const exact = byId.get(query.startsWith(prefix) ? query.slice(prefix.length) : query);
    const candidates = exact ? [exact] : byName.get(key(query)) ?? [];
    const result = { status: candidates.length > 1 ? "ambiguous" : candidates.length ? "resolved" : "name_only", candidates };
    cached.set(query, result);
    return result;
  };
  const knows = (character: string, knownBy: string[]) => {
    const viewer = identity(character);
    if (viewer.status === "ambiguous") return false;
    return knownBy.some((name) => {
      const owner = identity(name);
      if (owner.status === "ambiguous") return false;
      if (viewer.status === "resolved" && owner.status === "resolved") return viewer.candidates[0].id === owner.candidates[0].id;
      return viewer.status === "name_only" && owner.status === "name_only" && key(character) === key(name);
    });
  };
  return { identity, knows };
}

export function characterKnows(world: World, character: string, knownBy: string[]) {
  return createKnowledgeResolver(world).knows(character, knownBy);
}

export function characterSecrets(world: World, character: string, resolver = createKnowledgeResolver(world)) {
  const facts = world.entries.flatMap((entry) => {
    const secrets = (entry.secretFacts ?? []).map((fact) => ({ ...fact, certainty: fact.certainty ?? "disputed" }));
    const whole = entry.visibility === "gm_only" && entry.content ? [{ id: entry.id, text: entry.content, knownBy: entry.knownBy ?? [], certainty: effectiveCertainty(entry) }] : [];
    return [...secrets, ...whole].filter((fact) => resolver.knows(character, fact.knownBy)).map((fact) => ({ entry_id: entry.id, entry_title: entry.title, fact_id: fact.id, fact: fact.text, certainty: fact.certainty ?? "disputed" }));
  });
  const states = currentState(world).filter((state) => state.visibility === "gm_only" && resolver.knows(character, state.knownBy ?? [])).map((state) => ({ entry_id: state.subjectId ?? "", entry_title: state.subject, fact_id: state.id, fact: `${state.field}：${state.to}`, certainty: "confirmed" as const }));
  return [...facts, ...states];
}

export function automaticCharacterKnowledge(world: World, activeIds: string[], protagonistId: string | null, action: string) {
  const context = key(action);
  const eligible = world.entries.filter((entry) => entry.type === "角色" && (entry.id === protagonistId || activeIds.includes(entry.id) || [entry.title, ...(entry.aliases ?? [])].some((name) => name.length >= 2 && context.includes(key(name)))));
  eligible.sort((a, b) => Number(b.id === protagonistId) - Number(a.id === protagonistId));
  const resolver = createKnowledgeResolver(world);
  let chars = 0;
  const characters = eligible.slice(0, 6).map((entry) => {
    const all = characterSecrets(world, entry.id, resolver);
    const known = [] as typeof all;
    for (const fact of all) {
      if (known.length >= 12 || chars + fact.fact.length > 8000 || /[A-Za-z0-9+/]{512,}={0,2}/.test(fact.fact)) continue;
      known.push(fact); chars += fact.fact.length;
    }
    return { character_id: entry.id, character: entry.title, known_secrets: known, omitted_count: all.length - known.length, total_known: all.length };
  });
  return { audience: "gm", characters, omitted_character_ids: eligible.slice(6).map((entry) => entry.id),
    note: "这是已登记的秘密知情范围，不等于掌握全部公开知识。claim/inference/disputed 仍是说法、推测或争议；不能升级成世界事实。未登记知情不能推定已知；未列角色需另查。" };
}
