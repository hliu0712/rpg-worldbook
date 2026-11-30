import { storageDigest } from "./storage-codec";
import { activeCheckpoint, ensureWorldBranches, fetchLibraryItem, type LibraryData } from "./worldbook";

export type ReadExpectation = { expected_checkpoint_id?: string; expected_branch_id?: string; expected_read_version?: string };
export type ReadVersionCache = Map<string, Promise<string>>;

// Only the current world's readable state participates: unrelated worlds and
// historical branch snapshots must not invalidate an otherwise current page.
export async function worldReadVersion(library: LibraryData, worldId: string, cache?: ReadVersionCache, legacy = false): Promise<string> {
  const existing = cache?.get(worldId+(legacy?":legacy":""));
  if (existing) return existing;
  const computation = (async () => {
    const source = library.worlds.find((world) => world.id === worldId);
    if (!source) throw new Error("找不到目标世界");
    const world = ensureWorldBranches(source, library.sessions), head = activeCheckpoint(world);
    const visible = new Set(head?.sessionIds ?? []);
    const sessions=[];
    for(const session of library.sessions.filter(session=>session.worldId===worldId&&visible.has(session.id)).sort((a,b)=>a.id.localeCompare(b.id))) {
      const {rawText,rawTextDigest,rawTextDeferred,...metadata}=session;
      void rawTextDeferred;
      const {rawTextDigest:ignoredDigest,rawTextDeferred:ignoredDeferred,...original}=session;
      void ignoredDigest;void ignoredDeferred;
      sessions.push(legacy ? original : {...metadata,rawTextDigest:rawTextDigest??await storageDigest(rawText)});
    }
    const body = JSON.stringify({ id: world.id, name: world.name, genre: world.genre, premise: world.premise,
      protagonistId: world.protagonistId, canonicalNames: world.canonicalNames, savePolicy: world.savePolicy,
      branchId: world.activeBranchId, branchName: world.branches?.find((branch) => branch.id === world.activeBranchId)?.name,
      checkpointId: head?.id, entries: world.entries, stateEvents: world.stateEvents,
      sceneEpoch: head?.sceneEpoch, continuation: head?.continuation, currentScene: head?.currentScene, openThreads: head?.openThreads, threadNotes: head?.threadNotes,
      clock: head?.clock ?? world.clock, agendas: head?.agendas ?? world.agendas, offscreenEvents: head?.offscreenEvents ?? world.offscreenEvents,
      workingClock: world.clock, workingAgendas: world.agendas, workingOffscreenEvents: world.offscreenEvents,
      chapterGuidance:head?.chapterGuidance, workingChapterGuidance:world.chapterGuidance,
      sessions });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
    return `${legacy?"rv2":"rv3"}-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  })();
  cache?.set(worldId+(legacy?":legacy":""), computation);
  return computation;
}

export async function checkReadSnapshot(library: LibraryData, worldId: string, expected: ReadExpectation, cache?: ReadVersionCache) {
  const source = library.worlds.find((world) => world.id === worldId && !library.deletedWorldIds?.includes(world.id));
  if (!source) return { status: "not_found" as const, requires_refresh: true, world_id: worldId, message: "世界不存在或已删除，请重新选择世界。" };
  const world = ensureWorldBranches(source, library.sessions), head = activeCheckpoint(world);
  const version = await worldReadVersion(library, worldId, cache);
  const legacyMatches=expected.expected_read_version?.startsWith("rv2-") && !library.sessions.some(session=>session.worldId===worldId&&session.rawTextDeferred) && await worldReadVersion(library,worldId,cache,true)===expected.expected_read_version;
  if (!head || (expected.expected_checkpoint_id && head.id !== expected.expected_checkpoint_id) || (expected.expected_branch_id && world.activeBranchId !== expected.expected_branch_id) || (expected.expected_read_version && version !== expected.expected_read_version && !legacyMatches)) {
    return { status: "snapshot_changed" as const, requires_refresh: true, world_id: worldId, current_checkpoint_id: head?.id ?? null, current_branch_id: world.activeBranchId,
      message: "存档点、世界线或世界资料已经改变；本次没有返回正文。请重新接档，不要接着拼接旧页。", next_call: { tool: "resume_world", arguments: { world_id: worldId } } };
  }
  return { status: "ok" as const, checkpoint_id: head.id, branch_id: world.activeBranchId!, read_version: version };
}

export async function fetchSnapshotItem(library: LibraryData, request: { id: string; offset_chars?: number } & ReadExpectation, baseUrl: string, maxChars: number, cache?: ReadVersionCache) {
  const { id, offset_chars = 0 } = request;
  const snapshot = await checkReadSnapshot(library, id.split(":")[1] ?? "", request, cache);
  if (snapshot.status !== "ok") return { ...snapshot, id };
  const item = fetchLibraryItem(library, id, baseUrl, maxChars, offset_chars);
  if (!item) return { status: "not_found" as const, id, error: "当前世界线找不到此记忆" };
  const expected = { expected_checkpoint_id: snapshot.checkpoint_id, expected_branch_id: snapshot.branch_id, expected_read_version: snapshot.read_version };
  const next = item.metadata?.next_offset;
  return { status: "ok" as const, id, item: { ...item, metadata: { ...item.metadata, source_checkpoint_id: snapshot.checkpoint_id, source_branch_id: snapshot.branch_id, source_read_version: snapshot.read_version },
    next_call: typeof next === "number" ? { tool: "fetch", arguments: { id, offset_chars: next, max_chars: Math.max(1000, maxChars), ...expected } } : null } };
}
