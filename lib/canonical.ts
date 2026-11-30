import { activeCheckpoint, ensureWorldBranches, updateWorkingCheckpoint, type World } from "./worldbook";
import { normalizeEntityRef } from "./entity-ref";

const key = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase();

export function projectCanonicalNames(world: World): World {
  const names = world.canonicalNames ?? {};
  if (!Object.keys(names).length) return world;
  const rename = (value: string) => {
    const matches = world.entries.filter((entry) => {
      const canonical = names[entry.id];
      return canonical && [entry.title, ...(entry.aliases ?? []), ...canonical.aliases].some((item) => key(item) === key(value));
    });
    return matches.length === 1 ? names[matches[0].id].title : value;
  };
  return {
    ...world,
    entries: world.entries.map((entry) => {
      const canonical = names[entry.id];
      return {
        ...entry,
        ...(canonical ? { title: canonical.title, aliases: [...new Set([...canonical.aliases, ...(entry.aliases ?? []), entry.title])].filter((item) => key(item) !== key(canonical.title)) } : {}),
        knownBy: entry.knownBy?.map(rename), appliesTo: entry.appliesTo?.map(rename),
        atomicFacts: entry.atomicFacts?.map((fact) => ({ ...fact, knownBy: fact.knownBy.map(rename), appliesTo: fact.appliesTo.map(rename) })),
        readConditions: entry.readConditions ? Object.fromEntries(Object.entries(entry.readConditions).map(([kind, conditions]) => [kind, conditions.map((condition) => condition.kind === "state" && condition.equals ? { ...condition, equals: rename(condition.equals) } : { ...condition })])) : undefined,
        secretFacts: entry.secretFacts?.map((fact) => ({ ...fact, knownBy: fact.knownBy.map(rename) })),
      };
    }),
    stateEvents: world.stateEvents?.map((state) => ({ ...state,
      subject: state.subjectId && names[state.subjectId] ? names[state.subjectId].title : rename(state.subject),
      to: rename(state.to), knownBy: state.knownBy?.map(rename),
    })),
    agendas: world.agendas?.map((agenda) => ({ ...agenda, actor: agenda.actorId && names[agenda.actorId] ? names[agenda.actorId].title : rename(agenda.actor), knownBy: agenda.knownBy.map(rename) })),
    offscreenEvents: world.offscreenEvents?.map((event) => ({ ...event, actor: rename(event.actor), knownBy: event.knownBy.map(rename) })),
  };
}

export function renameWorldEntity(world: World, input: string, newTitle: string, expectedCheckpoint: string, mutationId: string, baseRevision: number): World {
  const ready = ensureWorldBranches(world);
  const base = activeCheckpoint(ready);
  if (!base || base.id !== expectedCheckpoint) throw new Error("存档点已变化，请重新核对后改名");
  if (ready.mutationLog?.some((event) => event.mutationId === mutationId)) throw new Error("改名事务 ID 已使用，请核对结果");
  const id = normalizeEntityRef(ready, input);
  const entry = ready.entries.find((item) => item.id === id)!;
  const title = newTitle.trim();
  if (!title || title.length > 160) throw new Error("新名称长度不正确");
  if (key(entry.title) === key(title)) throw new Error("实体已经使用这个名称");
  if (ready.entries.some((item) => item.id !== id && [item.title, ...(item.aliases ?? [])].some((name) => key(name) === key(title) || key(name) === key(entry.title)))) {
    throw new Error("新旧名称被其他实体占用，请先核对重名实体");
  }
  const canonicalNames = { ...ready.canonicalNames, [id]: { title, aliases: [...new Set([...(ready.canonicalNames?.[id]?.aliases ?? []), ...(entry.aliases ?? []), entry.title])] } };
  const updated = updateWorkingCheckpoint(projectCanonicalNames({ ...ready, canonicalNames }));
  const result = activeCheckpoint(updated);
  if (!result || result.id === base.id || result.entries.find((item) => item.id === id)?.title !== title) throw new Error("改名没有生成新的权威存档点");
  return { ...updated, mutationLog: [...(ready.mutationLog ?? []), {
    mutationId, kind: "rename", baseRevision, resultRevision: baseRevision + 1,
    baseCheckpoint: base.id, resultCheckpoint: result.id, branchId: ready.activeBranchId!,
    changesApplied: [id], statesApplied: [], createdAt: new Date().toISOString(),
  }] };
}
