import { resolveProtagonist, type LibraryData, type World } from "./worldbook";

export function resumeDirectoryEntry(world: World) {
  const protagonist = resolveProtagonist(world);
  const branch = world.branches?.find(item => item.id === world.activeBranchId);
  return {
    id: world.id, world_name: world.name,
    protagonist: protagonist?.visibility === "gm_only" ? null : protagonist?.title ?? null,
    names: [world.name, protagonist?.title, ...(protagonist?.aliases ?? [])].filter((name): name is string => !!name),
    branch_id: branch?.id ?? `branch-${world.id}-main`, branch_name: branch?.name ?? "主线",
  };
}

export function selectDirectoryWorld(entries: ReturnType<typeof resumeDirectoryEntry>[], query: string, worldId?: string) {
  const norm = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase();
  const key = norm(query).replace(/^(?:继续|接着玩|接续)\s*/, "").replace(/[。！!？?]+$/, "").trim();
  let matches = entries.filter(entry => {
    if (worldId) return entry.id === worldId;
    return !key || entry.names.some(name => {
      const normalized = norm(name);
      return normalized === key || (key.length >= 2 && (normalized.includes(key) || key.includes(normalized)));
    });
  });
  // Mixed-language shorthand, e.g. "CS 生涯" for "Counter-Strike｜职业选手生涯".
  // Require every token, and only try shorthand after registered-name matching.
  const tokens = key.match(/[a-z0-9]+|[\p{Script=Han}]+/gu) ?? [];
  if (!worldId && !matches.length && tokens.length > 1) {
    matches = entries.filter(entry => entry.names.some(name => {
      const normalized = norm(name);
      const initials = (normalized.match(/[a-z]+(?:[- ]+[a-z]+)+/g) ?? [])
        .map(phrase => phrase.split(/[- ]+/).map(word => word[0]).join(""));
      return tokens.every(token => normalized.includes(token) || initials.includes(token));
    }));
  }
  function candidate({ id, world_name, protagonist, branch_id, branch_name }: ReturnType<typeof resumeDirectoryEntry>) {
    return { world_id: id, world_name, protagonist, branch_id, branch_name };
  }
  if (matches.length === 1) return { status: "matched" as const, world: candidate(matches[0]) };
  return {
    status: matches.length ? "needs_choice" as const : "not_found" as const,
    candidates: (matches.length ? matches : entries).map(candidate),
    message: matches.length ? "有多个可能的世界，请让用户选择 world_id；未切换任何世界线。" : "没有找到对应世界；请核对名称或选择现有世界，不要自行猜测。",
  };
}

export function selectResumeWorld(library: LibraryData, query: string, worldId?: string) {
  return selectDirectoryWorld(library.worlds.filter(world => !library.deletedWorldIds?.includes(world.id)).map(resumeDirectoryEntry), query, worldId);
}
