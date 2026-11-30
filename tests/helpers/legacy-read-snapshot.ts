// Frozen v71 protocol fixture for upgrade compatibility tests.
import { activeCheckpoint, ensureWorldBranches, fetchLibraryItem, type LibraryData } from "../../lib/worldbook";

export type ReadExpectation = { expected_checkpoint_id?: string; expected_branch_id?: string; expected_read_version?: string };
export type ReadVersionCache = Map<string, Promise<string>>;

// Only the current world's readable state participates: unrelated worlds and
// historical branch snapshots must not invalidate an otherwise current page.
export async function worldReadVersion(library: LibraryData, worldId: string, cache?: ReadVersionCache): Promise<string> {
  const existing = cache?.get(worldId);
  if (existing) return existing;
  const computation = (async () => {
    const source = library.worlds.find((world) => world.id === worldId);
    if (!source) throw new Error("找不到目标世界");
    const world = ensureWorldBranches(source, library.sessions), head = activeCheckpoint(world);
    const visible = new Set(head?.sessionIds ?? []);
    const body = JSON.stringify({ id: world.id, name: world.name, genre: world.genre, premise: world.premise,
      protagonistId: world.protagonistId, canonicalNames: world.canonicalNames, savePolicy: world.savePolicy,
      branchId: world.activeBranchId, branchName: world.branches?.find((branch) => branch.id === world.activeBranchId)?.name,
      checkpointId: head?.id, entries: world.entries, stateEvents: world.stateEvents,
      sceneEpoch: head?.sceneEpoch, continuation: head?.continuation, currentScene: head?.currentScene, openThreads: head?.openThreads, threadNotes: head?.threadNotes,
      clock: head?.clock ?? world.clock, agendas: head?.agendas ?? world.agendas, offscreenEvents: head?.offscreenEvents ?? world.offscreenEvents,
      workingClock: world.clock, workingAgendas: world.agendas, workingOffscreenEvents: world.offscreenEvents,
      chapterGuidance:head?.chapterGuidance, workingChapterGuidance:world.chapterGuidance,
      sessions: library.sessions.filter((session) => session.worldId === worldId && visible.has(session.id)).sort((a, b) => a.id.localeCompare(b.id)) });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
    return `rv2-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  })();
  cache?.set(worldId, computation);
  return computation;
}
