import type { StateEvent, World, WorldEntry } from "./worldbook";

export type ReadCondition = { kind: "entity" | "present" | "scene" | "tag" | "state"; value: string; field?: string; equals?: string };
export type ReadConditions = { all?: ReadCondition[]; any?: ReadCondition[]; exclude?: ReadCondition[] };
const key = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase();

export function checkConditions(conditions: ReadConditions | undefined, world: World, scene: string, relevantIds: Set<string>, states: StateEvent[]) {
  const relevant = world.entries.filter((entry) => relevantIds.has(entry.id));
  const test = (condition: ReadCondition) => {
    switch (condition.kind) {
      case "entity": return relevantIds.has(condition.value);
      // Presence requires a ledger location exactly equal to the recorded scene.
      // Mentioning a name (including in a memory or a thread) cannot grant it.
      case "present": return !!scene && states.some((state) => state.subjectId === condition.value && key(state.field) === "位置" && key(state.to) === key(scene));
      case "scene": return key(condition.value).length >= 2 && key(scene).includes(key(condition.value));
      case "tag": return relevant.some((entry) => entry.tags.some((tag) => key(tag) === key(condition.value)));
      case "state": return !!condition.field && condition.equals !== undefined && states.some((state) => state.subjectId === condition.value && key(state.field) === key(condition.field!) && key(state.to) === key(condition.equals!));
    }
  };
  const all = (conditions?.all ?? []).map(test), any = (conditions?.any ?? []).map(test), exclude = (conditions?.exclude ?? []).map(test);
  return { matched: all.every(Boolean) && (!any.length || any.some(Boolean)) && !exclude.some(Boolean), all, any, exclude };
}

export function relatedEntryDistances(entries: WorldEntry[], seeds: Set<string>, protagonistId?: string) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const neighbors = new Map<string, Set<string>>();
  for (const entry of entries) for (const id of entry.relatedEntityIds ?? []) {
    if (!byId.has(id) || id === protagonistId || entry.id === protagonistId || entry.id === id) continue;
    if (!neighbors.has(entry.id)) neighbors.set(entry.id, new Set());
    if (!neighbors.has(id)) neighbors.set(id, new Set());
    neighbors.get(entry.id)!.add(id); neighbors.get(id)!.add(entry.id);
  }
  const distances = new Map([...seeds].filter((id) => id !== protagonistId && byId.has(id)).slice(0, 24).map((id) => [id, 0]));
  let frontier = [...distances.keys()], expanded = 0;
  for (let hop = 1; hop <= 2; hop++) {
    const next: string[] = [];
    for (const id of frontier) for (const neighbor of [...(neighbors.get(id) ?? [])].slice(0, 8)) {
      if (distances.has(neighbor) || expanded >= 24) continue;
      distances.set(neighbor, hop); next.push(neighbor); expanded++;
    }
    frontier = next;
  }
  return distances;
}
