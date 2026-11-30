import { checkpointPayload, archiveAfterWrite } from "./checkpoint-archive";
import { resumeDirectoryEntry, selectDirectoryWorld, selectResumeWorld } from "../lib/resume-world";
import { activeCheckpoint, ensureWorldBranches, createWorldInLibrary, cloneDefaultLibrary, normalizeLibrary, type LibraryData, type MutationAudit, type SessionRecord, type World, type Checkpoint } from "../lib/worldbook";
import { decodeStoredJson, encodeStoredValue, storedJsonFingerprint, storageDigest } from "../lib/storage-codec";

export const OWNER_SCOPE = "site-owner";
const PART_SIZE = 300_000;
type LegacyRow = { library_json: string; revision: number; updated_at: string };
type HeadRow = { world_ids: string; session_ids: string; active_world_id: string; deleted_world_ids: string; revision: number; updated_at: string };
type PartRow = { kind: string; item_id: string; part_index: number; payload: string };
export type StoredLibrary = { library: LibraryData; revision: number; updatedAt: string };
// Request-local metadata: no globally cached library and no extra stored data.
const snapshots = new WeakMap<StoredLibrary, { database: D1Database; ownerId: string; revision: number; fingerprints: Map<string, string>; scope?: string; head?: HeadRow; branchOnly?: boolean }>();
function rememberSnapshot(stored: StoredLibrary, database: D1Database, ownerId: string, fingerprints: Map<string, string>, scope?: string, head?: HeadRow, branchOnly = false) {
  snapshots.set(stored, { database, ownerId, revision: stored.revision, fingerprints, scope, head, branchOnly });
  return stored;
}
export class SessionIdConflict extends Error {
  constructor() { super("提交编号已用于其他世界，请核对本次提交编号"); }
}

export class StorageVerificationError extends Error {
  readonly code = "STORAGE_READBACK_MISMATCH";
  constructor() { super("存档已尝试写入，但读回内容或版本不符；先核对原提交，不要更换编号。"); }
}
export type MutationReceipt = { id: string; digest: string };

export async function getWorldMutationEvents(database: D1Database, worldId: string, limit = 10, ownerId = OWNER_SCOPE): Promise<MutationAudit[]> {
  const rows = await database.prepare("SELECT event_json FROM worldbook_events WHERE owner_id = ? AND world_id = ? ORDER BY revision DESC LIMIT ?")
    .bind(ownerId, worldId, limit).all<{ event_json: string }>();
  return rows.results.map((row) => JSON.parse(row.event_json) as MutationAudit);
}

export async function getMutationReceipt(database: D1Database, id: string, ownerId = OWNER_SCOPE): Promise<{ digest: string; revision: number } | null> {
  return database.prepare("SELECT digest, revision FROM worldbook_mutations WHERE owner_id = ? AND mutation_id = ?")
    .bind(ownerId, id).first<{ digest: string; revision: number }>();
}

function ids(json: string): string[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value) || !value.every((id) => typeof id === "string")) throw new Error("云端目录数据格式无效");
  return value;
}

export async function getStoredLibrary(database: D1Database, ownerId = OWNER_SCOPE, scope?: string, history = true, rawHistory = history, resumeRead = false, searchRead = false): Promise<StoredLibrary | null> {
  // Both reads share the same D1 batch transaction, so a concurrent writer
  // cannot mix a new directory with old record chunks.
  const [headResult, partsResult] = await database.batch([
    database.prepare("SELECT world_ids, session_ids, active_world_id, deleted_world_ids, revision, updated_at FROM worldbook_heads WHERE owner_id = ?").bind(ownerId),
    database.prepare("SELECT kind, item_id, part_index, payload FROM worldbook_parts WHERE owner_id = ?" + (scope ? " AND kind IN ('world', 'directory') AND item_id = ?" : "") + " ORDER BY kind, item_id, part_index").bind(ownerId, ...(scope ? [scope] : [])),
  ]);
  const fingerprints = new Map<string, string>();
  let deferredSessions: SessionRecord[] | undefined;
  const head = (headResult as unknown as { results: HeadRow[] }).results[0];
  if (head) {
    let worldIds = ids(head.world_ids), sessionIds = ids(head.session_ids);
    if (scope && !worldIds.includes(scope)) return null;
    const results = (partsResult as unknown as { results: PartRow[] }).results;
    const grouped = new Map<string, string[]>();
    for (const part of results) {
      const key = part.kind + ":" + part.item_id;
      const pieces = grouped.get(key) ?? [];
      if (part.part_index !== pieces.length) throw new Error("云端记录缺少分片，请刷新后重试");
      pieces.push(part.payload);
      grouped.set(key, pieces);
    }
    async function read<T>(kind: string, id: string): Promise<T> {
      const pieces = grouped.get(kind + ":" + id);
      if (!pieces?.length) throw new Error("云端记录缺少分片，请刷新后重试");
      const json = await decodeStoredJson(kind==="checkpoint" ? await checkpointPayload(pieces) : pieces.join(""));
      grouped.delete(kind + ":" + id);
      fingerprints.set(kind + ":" + id, await storedJsonFingerprint(json));
      const item = JSON.parse(json) as T;
      if (!item || typeof item !== "object" || !("id" in item) || item.id !== id) throw new Error("云端记录 ID 不匹配");
      return item;
    }
    let scopedWorld: World | undefined;
    if (scope && resumeRead && !grouped.has("directory:" + scope)) {
      // Pre-directory split saves have only a global session ID list.
      // Read records individually so even this fallback never fetches all checkpoints.
      deferredSessions = [];
      if (searchRead) {
        scopedWorld = await read<World>("world", scope);
        const point = activeCheckpoint(scopedWorld);
        if (point) sessionIds = point.sessionIds;
        else if (worldIds.length > 1 && sessionIds.length) throw new Error("旧档没有世界剧情目录，请先保存该世界以建立目录");
      }
      for (const id of sessionIds) {
        const encoded = await branchRecord(database, "session", id, head.revision);
        if (encoded === null) throw new Error("云端剧情记录缺失");
        const session: SessionRecord = JSON.parse(await decodeStoredJson(encoded));
        if (session.id !== id) throw new Error("云端剧情记录 ID 不匹配");
        if (session.worldId === scope) deferredSessions.push(session);
      }
      worldIds = [scope];
      sessionIds = deferredSessions.map(session => session.id);
    } else if (scope) {
      if (!grouped.has("directory:" + scope)) return getStoredLibrary(database, ownerId); // legacy: migrate on a normal verified write
      const directory = await read<{id:string; sessionIds:string[];sessions?:SessionRecord[]}>("directory", scope);
      if(!rawHistory && directory.sessions?.every(session=>session.rawTextDigest)) deferredSessions=directory.sessions.map(session=>({...session,rawText:"",rawTextDeferred:true}));
      worldIds = [scope]; sessionIds = directory.sessionIds;
      if (searchRead && !deferredSessions) {
        deferredSessions = [];
        for (const id of sessionIds) {
          const encoded = await branchRecord(database, "session", id, head.revision);
          if (!encoded) throw new Error("云端剧情记录缺失");
          const session = JSON.parse(await decodeStoredJson(encoded)) as SessionRecord;
          if (session.id !== id || session.worldId !== scope) throw new SessionIdConflict();
          deferredSessions.push(session);
        }
      }
      if (!searchRead) {
        const extra = await database.batch([
          database.prepare("SELECT revision FROM worldbook_heads WHERE owner_id = ?").bind(ownerId),
          database.prepare("SELECT kind, item_id, part_index, payload FROM worldbook_parts WHERE owner_id = ? AND kind = 'session' AND item_id IN (SELECT value FROM json_each(?)) ORDER BY kind, item_id, part_index").bind(ownerId, JSON.stringify(deferredSessions ? [...deferredSessions].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id)).slice(0,6).map(session=>session.id) : sessionIds)),
        ]);
        if ((extra[0] as unknown as {results:{revision:number}[]}).results[0]?.revision !== head.revision) throw new Error("世界书读取期间发生更新，请重新读取");
        for (const part of (extra[1] as unknown as {results:PartRow[]}).results) {
          const key=part.kind+":"+part.item_id, pieces=grouped.get(key)??[];
          if(part.part_index!==pieces.length) throw new Error("云端记录缺少分片");
          pieces.push(part.payload); grouped.set(key,pieces);
        }
      }
    }
    // Decode sequentially: parallel inflation retains several large JSON
    // strings and byte buffers alongside their parsed snapshots.
    const worlds: World[] = [], sessions: SessionRecord[] = [];
    for (const id of worldIds) {
      const world=scopedWorld ?? await read<World>("world",id);
      for(const branch of world.branches??[]) for(let i=0;i<branch.checkpoints.length;i++) {
        const point=branch.checkpoints[i] as Checkpoint & {storageRef?:string};
        if(!point.storageRef || !history && (world.activeBranchId!==branch.id || branch.headId!==point.id)) continue;
        const ref=point.storageRef;
        if(ref!==world.id+"/"+point.id) throw new Error("历史快照引用无效");
        if(!grouped.has("checkpoint:"+ref)) {
          const extra=await database.batch([
            database.prepare("SELECT revision FROM worldbook_heads WHERE owner_id = ?").bind(ownerId),
            database.prepare("SELECT kind, item_id, part_index, payload FROM worldbook_parts WHERE owner_id = ? AND kind = 'checkpoint' AND item_id = ? ORDER BY kind, item_id, part_index").bind(ownerId,ref),
          ]);
          if((extra[0] as unknown as {results:{revision:number}[]}).results[0]?.revision!==head.revision) throw new Error("历史读取期间发生更新，请重新读取");
          grouped.set("checkpoint:"+ref,(extra[1] as unknown as {results:PartRow[]}).results.map(p=>p.payload));
        }
        const saved=await read<Checkpoint>("checkpoint",ref);
        branch.checkpoints[i]={...saved,id:point.id};
      }
      worlds.push(world);
    }
    const metadataById = new Map(deferredSessions?.map(session => [session.id, session]));
    for (const id of sessionIds) {
      const metadata = metadataById.get(id);
      const session = metadata && !grouped.has("session:" + id) ? metadata : await read<SessionRecord>("session", id);
      if (scope && session.worldId !== scope) throw new SessionIdConflict();
      sessions.push(session);
    }
    const library = normalizeLibrary({
      version: 1, activeWorldId: head.active_world_id, deletedWorldIds: ids(head.deleted_world_ids),
      worlds, sessions,
    });
    if (!library || library.worlds.length !== worldIds.length || library.sessions.length !== sessionIds.length) throw new Error("云端目录与记录不一致");
    return rememberSnapshot({ library, revision: Number(head.revision), updatedAt: head.updated_at }, database, ownerId, fingerprints, scope, head);
  }
  return readLegacyLibrary(database, ownerId);
}

async function readLegacyLibrary(database: D1Database, ownerId: string): Promise<StoredLibrary | null> {
  const row = await database.prepare("SELECT library_json, revision, updated_at FROM worldbook_libraries WHERE owner_id = ?").bind(ownerId).first<LegacyRow>();
  if (!row) return null;
  const library = normalizeLibrary(JSON.parse(await decodeStoredJson(row.library_json)));
  if (!library) throw new Error("云端世界书数据格式无效");
  return rememberSnapshot({ library, revision: Number(row.revision), updatedAt: row.updated_at }, database, ownerId, new Map());
}

function branchIndex(world: World) {
  return {
    id: world.id, active_branch_id: world.activeBranchId,
    branches: (world.branches ?? []).map(branch => ({
      id: branch.id, name: branch.name, head_id: branch.headId,
      checkpoints: branch.checkpoints.map(point => ({
        id: point.id, parent_id: point.parentId, session_id: point.sessionId, created_at: point.createdAt,
      })),
    })),
  };
}

// Bound every response, including readback. A revision change invalidates all
// pages rather than joining parts from two different saves.
async function branchRecord(db: D1Database, kind: string, id: string, revision: number) {
  const chunks: string[] = [];
  const pageSize = 8;
  for (;;) {
    const [head, page] = await db.batch([
      db.prepare("SELECT revision FROM worldbook_heads WHERE owner_id = ?").bind(OWNER_SCOPE),
      db.prepare("SELECT kind, item_id, part_index, payload FROM worldbook_parts WHERE owner_id = ? AND kind = ? AND item_id = ? AND part_index >= ? ORDER BY part_index LIMIT ?")
        .bind(OWNER_SCOPE, kind, id, chunks.length, pageSize),
    ]);
    if ((head as unknown as {results:{revision:number}[]}).results[0]?.revision !== revision)
      throw new Error("读取期间世界书已更新，请重新查看世界线");
    const rows = (page as unknown as {results:PartRow[]}).results;
    for (const row of rows) {
      if (row.part_index !== chunks.length) throw new Error("云端记录缺少分片");
      chunks.push(row.payload);
    }
    if (rows.length < pageSize) return chunks.length ? (kind==="checkpoint" ? await checkpointPayload(chunks) : chunks.join("")) : null;
  }
}

// Keep searches scoped even for the original single-row storage format.
export async function searchWorldSnapshot(db: D1Database, worldId: string) {
  const stored = await getStoredLibrary(db, OWNER_SCOPE, worldId, false, false, true, true);
  let library = stored?.library;
  if (!library) {
    const head = await db.prepare("SELECT revision FROM worldbook_heads WHERE owner_id = ?").bind(OWNER_SCOPE).first();
    if (head) return null;
    library = cloneDefaultLibrary();
  }
  const world = library.worlds.find(item => item.id === worldId);
  if (!world) return null;
  const sessions = library.sessions.filter(item => item.worldId === worldId);
  const activeWorldId = (stored && snapshots.get(stored)?.head?.active_world_id) ?? library.activeWorldId;
  return {revision:stored?.revision ?? 0, library:{...library, activeWorldId, worlds:[ensureWorldBranches(world, sessions)], sessions}};
}

export async function worldLookup(db: D1Database, worldId: string, options?: {points?: string[]; branchHeads?: string[]; parents?: number}) {
  const stored = await searchWorldSnapshot(db, worldId);
  if (!stored) throw new Error("找不到目标世界");
  if (!options) return stored.library;
  const world = stored.library.worlds[0];
  const wanted = new Set(options?.points);
  const active = world.branches?.find(branch => branch.id === world.activeBranchId);
  const lineage = new Map(active?.checkpoints.map(point => [point.id, point]));
  let parent = activeCheckpoint(world)?.parentId;
  for (let i = 0; parent && i < (options?.parents ?? 0); i++) {
    wanted.add(parent);
    parent = lineage.get(parent)?.parentId;
  }
  for (const branch of world.branches ?? []) {
    if (options?.branchHeads?.includes(branch.id)) wanted.add(branch.headId);
    for (const [index, point] of branch.checkpoints.entries()) {
      const ref = (point as Checkpoint & {storageRef?:string}).storageRef;
      if (!ref || !wanted.has(point.id)) continue;
      if (ref !== worldId + "/" + point.id) throw new Error("历史快照引用无效");
      const encoded = await branchRecord(db, "checkpoint", ref, stored.revision);
      if (!encoded) throw new Error("历史快照缺失");
      const saved: Checkpoint = JSON.parse(await decodeStoredJson(encoded));
      if (saved.id !== ref) throw new Error("历史快照 ID 不匹配");
      branch.checkpoints[index] = {...saved, id:point.id};
    }
  }
  return stored.library;
}

export async function loadSearchSources(db: D1Database, stored: NonNullable<Awaited<ReturnType<typeof searchWorldSnapshot>>>, sessionIds: Set<string>) {
  const world = stored.library.worlds[0];
  const visible = new Set(activeCheckpoint(world)?.sessionIds);
  for (let i = 0; i < stored.library.sessions.length; i++) {
    const session = stored.library.sessions[i];
    if (!session.rawTextDeferred || !visible.has(session.id) || !sessionIds.has(session.id)) continue;
    const encoded = await branchRecord(db, "session", session.id, stored.revision);
    if (!encoded) throw new Error("云端剧情记录缺失");
    const source: SessionRecord = JSON.parse(await decodeStoredJson(encoded));
    if (source.id !== session.id || source.worldId !== world.id) throw new SessionIdConflict();
    stored.library.sessions[i] = source;
  }
}

export async function resolveResumeLibrary(db: D1Database, query: string, worldId?: string) {
  if (worldId) {
    const stored = await getStoredLibrary(db, OWNER_SCOPE, worldId, false, false, true);
    if (stored) return { library: stored.library, resolution: selectResumeWorld(stored.library, query, worldId) };
  }
  const head = await db.prepare("SELECT world_ids, deleted_world_ids, revision FROM worldbook_heads WHERE owner_id = ?")
    .bind(OWNER_SCOPE).first<Pick<HeadRow, "world_ids" | "deleted_world_ids" | "revision">>();
  if (!head) {
    const library = (await getStoredLibrary(db))?.library ?? cloneDefaultLibrary();
    return {library, resolution: selectResumeWorld(library, query, worldId)};
  }
  const deleted = new Set(ids(head.deleted_world_ids));
  const entries: ReturnType<typeof resumeDirectoryEntry>[] = [];
  for (const id of ids(head.world_ids)) {
    if (deleted.has(id)) continue;
    const encoded = await branchRecord(db, "resume_index", id, head.revision);
    let entry: ReturnType<typeof resumeDirectoryEntry>;
    if (encoded !== null) {
      entry = JSON.parse(await decodeStoredJson(encoded));
    } else {
      // Before v81 only the current world record is needed to derive its names.
      const raw = await branchRecord(db, "world", id, head.revision);
      if (raw === null) throw new Error("接档目录缺少对应世界记录");
      entry = resumeDirectoryEntry(JSON.parse(await decodeStoredJson(raw)));
    }
    if (entry.id !== id) throw new Error("接档目录与世界 ID 不一致");
    entries.push(entry);
  }
  const resolution = selectDirectoryWorld(entries, query, worldId);
  if (resolution.status !== "matched") return {resolution};
  const stored = await getStoredLibrary(db, OWNER_SCOPE, resolution.world.world_id, false, false, true);
  if (!stored || stored.revision !== head.revision) throw new Error("接档期间世界书已更新，请重新接档");
  return {resolution, library: stored.library};
}

type SelectPoint = (world: World) => string | null | undefined;

async function branchBaseline(db: D1Database, worldId: string, select: SelectPoint) {
  const head = await db.prepare("SELECT world_ids, session_ids, active_world_id, deleted_world_ids, revision, updated_at FROM worldbook_heads WHERE owner_id = ?")
    .bind(OWNER_SCOPE).first<HeadRow>();
  if (!head) return getStoredLibrary(db); // Original single-row format, or first use.
  if (!ids(head.world_ids).includes(worldId)) throw new Error("找不到目标世界");
  const fingerprints = new Map<string, string>();
  async function read<T extends {id:string}>(kind: string, id: string): Promise<T> {
    const encoded = await branchRecord(db, kind, id, head!.revision);
    if (encoded === null) throw new Error("云端记录缺少分片");
    const json = await decodeStoredJson(encoded);
    const item = JSON.parse(json) as T;
    if (item?.id !== id) throw new Error("云端记录 ID 不匹配");
    fingerprints.set(kind + ":" + id, await storedJsonFingerprint(json));
    return item;
  }
  let world = await read<World>("world", worldId);
  if (!world.branches?.length || !world.activeBranchId) {
    // Only pre-branch records need session information to construct a root.
    const directory = await branchRecord(db, "directory", worldId, head.revision);
    const catalog = directory ? JSON.parse(await decodeStoredJson(directory)) : undefined;
    const sessions: SessionRecord[] = [];
    if (catalog?.sessions) sessions.push(...catalog.sessions);
    else for (const id of catalog?.sessionIds ?? ids(head.session_ids)) {
      const session = await read<SessionRecord>("session", id);
      if (session.worldId === worldId) sessions.push({...session, rawText:""});
    }
    world = ensureWorldBranches(world, sessions);
  }
  const id = select(world);
  if (id) for (const branch of world.branches ?? []) {
    const i = branch.checkpoints.findIndex(point => point.id === id);
    if (i < 0) continue;
    const point = branch.checkpoints[i] as Checkpoint & {storageRef?:string};
    if (point.storageRef) {
      const ref = worldId + "/" + id;
      if (point.storageRef !== ref) throw new Error("历史快照引用无效");
      branch.checkpoints[i] = {...await read<Checkpoint>("checkpoint", ref), id};
    }
    break;
  }
  const library: LibraryData = {version:1, activeWorldId:worldId, worlds:[world], sessions:[]};
  return rememberSnapshot({library, revision:head.revision, updatedAt:head.updated_at}, db, OWNER_SCOPE, fingerprints, worldId, head, true);
}

export async function listWorldBranches(db: D1Database, worldId: string) {
  const head = await db.prepare("SELECT revision FROM worldbook_heads WHERE owner_id = ?").bind(OWNER_SCOPE).first<{revision:number}>();
  if (head) {
    const encoded = await branchRecord(db, "branch_index", worldId, head.revision);
    if (encoded !== null) {
      const index = JSON.parse(await decodeStoredJson(encoded)) as ReturnType<typeof branchIndex>;
      if (index.id !== worldId) throw new Error("世界线目录 ID 不匹配");
      return index;
    }
  }
  // Existing saves gain an index on their next write. Listing is read-only.
  const snapshot = await branchBaseline(db, worldId, () => null);
  const library = snapshot?.library ?? cloneDefaultLibrary();
  const world = library.worlds.find(item => item.id === worldId);
  if (!world) throw new Error("找不到目标世界");
  return branchIndex(ensureWorldBranches(world, library.sessions));
}

export async function changeWorldBranch(db: D1Database, worldId: string, select: SelectPoint, change: (world: World) => World) {
  const baseline = await branchBaseline(db, worldId, select);
  const library = baseline?.library ?? cloneDefaultLibrary();
  const world = library.worlds.find(item => item.id === worldId);
  if (!world) throw new Error("找不到目标世界");
  const result = change(ensureWorldBranches(world, library.sessions));
  const next = {...library, worlds:library.worlds.map(item => item === world ? result : item)};
  const stored = await putStoredLibrary(db, next, baseline?.revision ?? 0, OWNER_SCOPE, undefined, baseline);
  if (!stored) throw new Error("世界线已更新，请重新查看当前存档点后再操作");
  return {result, stored};
}

// D1.batch is atomic. A unique write token guards every part operation after
// the compare-and-swap head update, so a losing writer cannot replace records.
export async function putStoredLibrary(database: D1Database, library: LibraryData, expectedRevision: number, ownerId = OWNER_SCOPE, receipt?: MutationReceipt, baseline?: StoredLibrary | null): Promise<StoredLibrary | null> {
  const current = baseline === undefined ? await getStoredLibrary(database, ownerId) : baseline;
  const snapshot = current ? snapshots.get(current) : undefined;
  if (current && (!snapshot || snapshot.database !== database || snapshot.ownerId !== ownerId || snapshot.revision !== current.revision)) throw new Error("无效的存储基准快照");
  if ((current?.revision ?? 0) !== expectedRevision) return null;
  const head = await database.prepare("SELECT revision FROM worldbook_heads WHERE owner_id = ?").bind(ownerId).first<{ revision: number }>();
  if (head && head.revision !== expectedRevision) return null;
  if (snapshot?.scope && (library.worlds.length !== 1 || library.worlds[0].id !== snapshot.scope)) throw new Error("独立世界写入范围无效");
  const oldWorlds = new Set((head ? current?.library.worlds ?? [] : []).map(item => item.id));
  const previousSessions = new Map((head ? current?.library.sessions ?? [] : []).map(item => [item.id, item]));
  const oldSessions = new Set(previousSessions.keys());
  const fingerprints = new Map(snapshot?.fingerprints ?? []);
  const verify = new Map<string, string | null>();
  const token = crypto.randomUUID();
  const now = new Date().toISOString();
  const nextRevision = expectedRevision + 1;
  const worldIds = snapshot?.scope ? ids(snapshot.head!.world_ids) : library.worlds.map(item=>item.id);
  let sessionIds = library.sessions.map(session => session.id);
  if (snapshot?.branchOnly) {
    if (library.sessions.length) throw new Error("世界线操作不能修改剧情原文");
    sessionIds = ids(snapshot.head!.session_ids);
  } else if (snapshot?.scope) {
    const otherSessionIds = ids(snapshot.head!.session_ids).filter(id => !oldSessions.has(id));
    const outsideScope = new Set(otherSessionIds);
    if (sessionIds.some(id => outsideScope.has(id))) throw new SessionIdConflict();
    sessionIds = otherSessionIds.concat(sessionIds);
  }
  const args = [JSON.stringify(worldIds), JSON.stringify(sessionIds), snapshot?.scope ? snapshot.head!.active_world_id : library.activeWorldId, snapshot?.scope ? snapshot.head!.deleted_world_ids : JSON.stringify(library.deletedWorldIds ?? []), nextRevision, token, now];
  const statements: D1PreparedStatement[] = [head
    ? database.prepare("UPDATE worldbook_heads SET world_ids = ?, session_ids = ?, active_world_id = ?, deleted_world_ids = ?, revision = ?, write_token = ?, updated_at = ? WHERE owner_id = ? AND revision = ?").bind(...args, ownerId, expectedRevision)
    : database.prepare("INSERT OR IGNORE INTO worldbook_heads (world_ids, session_ids, active_world_id, deleted_world_ids, revision, write_token, updated_at, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(...args, ownerId)];
  const guard = "EXISTS (SELECT 1 FROM worldbook_heads WHERE owner_id = ? AND write_token = ?)";
  for (const worldId of oldWorlds.keys()) {
    if (!library.worlds.some(world=>world.id===worldId)) statements.push(database.prepare(`DELETE FROM worldbook_save_drafts WHERE owner_id = ? AND world_id = ? AND ${guard}`).bind(ownerId,worldId,ownerId,token));
    if (!library.worlds.some(world=>world.id===worldId)) for (const table of ["worldbook_autosave_turns", "worldbook_autosave_buffers"]) statements.push(database.prepare(`DELETE FROM ${table} WHERE owner_id = ? AND world_id = ? AND ${guard}`).bind(ownerId,worldId,ownerId,token));
  }
  const previousHeads = new Set((current?.library.worlds ?? []).flatMap(w=>(w.branches??[]).map(b=>w.id+"/"+b.headId)));
  const promotedHeads = new Set(library.worlds.flatMap(w=>(w.branches??[]).map(b=>w.id+"/"+b.headId)).filter(id=>!previousHeads.has(id)));
  const checkpoints: (Checkpoint & {id:string})[] = [];
  const worlds = library.worlds.map(world=>({...world, branches:world.branches?.map(branch=>({...branch,checkpoints:branch.checkpoints.map(point=>{
    const existing=(point as Checkpoint & {storageRef?:string}).storageRef;
    const ref=world.id+"/"+point.id;
    if(existing && (existing!==ref || !snapshot?.scope)) throw new Error("历史快照引用不能由导入数据指定");
    if(!existing) checkpoints.push({...point,id:ref});
    const {entries,stateEvents,agendas,offscreenEvents,...metadata}=point;
    return {...metadata,entries:[],stateEvents:[],storageRef:ref};
  })}))}));
  const directories=[];
  for(const world of snapshot?.branchOnly ? [] : library.worlds) {
    const sessions=[];
    for(const session of library.sessions.filter(session=>session.worldId===world.id)) {
      const {rawText,rawTextDeferred,rawTextDigest,...metadata}=session;
      void rawTextDeferred;
      sessions.push({...metadata,rawTextDigest:rawTextDigest??await storageDigest(rawText)});
    }
    directories.push({id:world.id,sessionIds:sessions.map(session=>session.id),sessions});
  }
  for (const [kind, previous, items] of [["world", oldWorlds, worlds], ["session", oldSessions, library.sessions], ["checkpoint", new Set<string>(), checkpoints], ["directory", snapshot?.branchOnly ? new Set<string>() : oldWorlds, directories], ["resume_index", oldWorlds, library.worlds.map(resumeDirectoryEntry)], ["branch_index", oldWorlds, library.worlds.filter(world => world.branches?.length && world.activeBranchId).map(branchIndex)]] as const) {
    const currentIds = new Set(items.map((item) => item.id));
    for (const id of previous.keys()) {
      if (!currentIds.has(id)) {
        statements.push(database.prepare(`DELETE FROM worldbook_parts WHERE owner_id = ? AND kind = ? AND item_id = ? AND ${guard}`).bind(ownerId, kind, id, ownerId, token));
        verify.set(kind + ":" + id, null);
        fingerprints.delete(kind + ":" + id);
      }
    }
    for (const item of items) {
      if(kind==="session" && (item as SessionRecord).rawTextDeferred) {
        if(!snapshot?.scope || previousSessions.get(item.id)!==item) throw new Error("未载入的历史原文不能被覆盖；请先完整读取该记录");
        continue;
      }
      const key = kind + ":" + item.id;
      const { payload: encoded, fingerprint } = await encodeStoredValue(item);
      if (head && fingerprints.get(key) === fingerprint && !(kind==="checkpoint" && promotedHeads.has(item.id))) continue;
      fingerprints.set(key, fingerprint);
      verify.set(key, await storageDigest(encoded));
      statements.push(database.prepare(`DELETE FROM worldbook_parts WHERE owner_id = ? AND kind = ? AND item_id = ? AND ${guard}`).bind(ownerId, kind, item.id, ownerId, token));
      for (let part = 0; part * PART_SIZE < encoded.length; part += 1) {
        statements.push(database.prepare(`INSERT INTO worldbook_parts (owner_id, kind, item_id, part_index, payload) SELECT ?, ?, ?, ?, ? WHERE ${guard}`)
          .bind(ownerId, kind, item.id, part, encoded.slice(part * PART_SIZE, (part + 1) * PART_SIZE), ownerId, token));
      }
    }
  }
  const oldEvents = new Set((current?.library.worlds ?? []).flatMap((world) => world.mutationLog ?? []).map((event) => event.mutationId));
  for (const world of library.worlds) for (const event of world.mutationLog ?? []) {
    if (oldEvents.has(event.mutationId)) continue;
    statements.push(database.prepare(`INSERT OR IGNORE INTO worldbook_events (owner_id, world_id, mutation_id, event_json, revision) SELECT ?, ?, ?, ?, ? WHERE ${guard}`)
      .bind(ownerId, world.id, event.mutationId, JSON.stringify(event), event.resultRevision, ownerId, token));
  }
  if (receipt) statements.push(database.prepare(`INSERT INTO worldbook_mutations (owner_id, mutation_id, digest, revision) SELECT ?, ?, ?, ? WHERE ${guard}`)
    .bind(ownerId, receipt.id, receipt.digest, nextRevision, ownerId, token));
  const results = await database.batch(statements);
  if ((results[0].meta.changes ?? 0) !== 1) return null;
  // Read back exact persisted compressed bytes in one coherent DB snapshot.
  // This verifies the write without decoding a second complete library.
  function verifyHead(recordedHead: HeadRow | null | undefined) {
    if (!recordedHead || recordedHead.revision !== nextRevision || recordedHead.world_ids !== args[0] ||
        recordedHead.session_ids !== args[1] || recordedHead.active_world_id !== args[2] ||
        recordedHead.deleted_world_ids !== args[3]) throw new StorageVerificationError();
  }
  function archivePreviousHeads() {
    for (const old of current?.library.worlds ?? []) {
      const updated=library.worlds.find(w=>w.id===old.id);
      if (!updated) continue;
      const heads=new Set(updated.branches?.map(b=>b.headId));
      for (const previous of new Set(old.branches?.map(b=>b.headId))) {
        if (!heads.has(previous)) archiveAfterWrite(database,old.id,previous);
      }
    }
  }
  if (snapshot?.branchOnly) {
    verifyHead(await database.prepare("SELECT world_ids, session_ids, active_world_id, deleted_world_ids, revision, updated_at FROM worldbook_heads WHERE owner_id = ?")
      .bind(ownerId).first<HeadRow>());
    for (const [key, expected] of verify) {
      const split = key.indexOf(":");
      const payload = await branchRecord(database, key.slice(0, split), key.slice(split + 1), nextRevision);
      if ((payload === null ? null : await storageDigest(payload)) !== expected) throw new StorageVerificationError();
    }
    archivePreviousHeads();
    return {library, revision:nextRevision, updatedAt:now};
  }
  const [checkedHead, checkedParts] = await database.batch([
    database.prepare("SELECT world_ids, session_ids, active_world_id, deleted_world_ids, revision, updated_at FROM worldbook_heads WHERE owner_id = ?").bind(ownerId),
    database.prepare("SELECT kind, item_id, part_index, payload FROM worldbook_parts WHERE owner_id = ? AND (kind || ':' || item_id) IN (SELECT value FROM json_each(?)) ORDER BY kind, item_id, part_index").bind(ownerId, JSON.stringify([...verify.keys()])),
  ]);
  const recordedHead = (checkedHead as unknown as { results: HeadRow[] }).results[0];
  verifyHead(recordedHead);
  const records = new Map<string, string[]>();
  for (const part of (checkedParts as unknown as { results: PartRow[] }).results) {
    const key = part.kind + ":" + part.item_id;
    if (!verify.has(key)) continue;
    const pieces = records.get(key) ?? [];
    if (part.part_index !== pieces.length) throw new StorageVerificationError();
    pieces.push(part.payload); records.set(key, pieces);
  }
  for (const [key, expected] of verify) {
    const pieces = records.get(key);
    if (expected === null ? !!pieces : !pieces || await storageDigest(pieces.join("")) !== expected) throw new StorageVerificationError();
  }
  archivePreviousHeads();
  return rememberSnapshot({ library, revision: nextRevision, updatedAt: now }, database, ownerId, fingerprints, snapshot?.scope, {...snapshot?.head, world_ids:args[0],session_ids:args[1],active_world_id:args[2],deleted_world_ids:args[3],revision:nextRevision,updated_at:now} as HeadRow);
}

// Creation appends to the catalog. Existing worlds, sessions and checkpoints
// are neither loaded nor re-encoded. All statements share one transaction.
export async function createStoredWorld(db: D1Database, name: string, genre: string, premise: string) {
  const empty: LibraryData = {version:1, activeWorldId:"", worlds:[], sessions:[]};
  const {world} = createWorldInLibrary(empty, name, genre, premise);
  const owner = OWNER_SCOPE;
  const head = () => db.prepare("SELECT revision FROM worldbook_heads WHERE owner_id = ?").bind(owner);
  if (!await head().first()) {
    // First use preserves sample worlds; original single-row saves migrate once.
    const legacy = await readLegacyLibrary(db, owner);
    const base = legacy?.library ?? cloneDefaultLibrary();
    const library = {...base, activeWorldId:world.id, worlds:[...base.worlds, world]};
    const saved = await putStoredLibrary(db, library, legacy?.revision ?? 0, owner, undefined, legacy);
    if (saved) return {world, revision:saved.revision};
    // Another initializer won the head insert. Append to its committed catalog.
  }
  const records = [
    ["world", world],
    ["directory", {id:world.id, sessionIds:[], sessions:[]}],
    ["resume_index", resumeDirectoryEntry(world)],
  ] as const;
  const token = crypto.randomUUID();
  const statements = [db.prepare("UPDATE worldbook_heads SET world_ids = json_insert(world_ids, '$[#]', ?), active_world_id = ?, revision = revision + 1, write_token = ?, updated_at = ? WHERE owner_id = ?")
    .bind(world.id, world.id, token, new Date().toISOString(), owner)];
  for (const [kind, item] of records) {
    const {payload} = await encodeStoredValue(item);
    for (let offset = 0; offset < payload.length; offset += PART_SIZE) {
      statements.push(db.prepare("INSERT INTO worldbook_parts (owner_id, kind, item_id, part_index, payload) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM worldbook_heads WHERE owner_id = ? AND write_token = ?)")
        .bind(owner, kind, world.id, offset / PART_SIZE, payload.slice(offset, offset + PART_SIZE), owner, token));
    }
  }
  const result = await db.batch([...statements, head()]);
  const receipt = (result.at(-1) as unknown as {results:{revision:number}[]}).results[0];
  if (!receipt || result.slice(0, -1).some(row => row.meta.changes !== 1)) throw new StorageVerificationError();
  return {world, revision:receipt.revision};
}

export async function mutateStoredLibrary<T>(
  database: D1Database, mutate: (library: LibraryData, currentRevision: number) => { library: LibraryData; result: T }, ownerId = OWNER_SCOPE, baseline?: StoredLibrary | null,
): Promise<{ stored: StoredLibrary; result: T }> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = attempt === 0 && baseline !== undefined ? baseline : await getStoredLibrary(database, ownerId, baseline ? snapshots.get(baseline)?.scope : undefined, !baseline || !snapshots.get(baseline)?.scope);
    const base = current?.library ?? cloneDefaultLibrary();
    const outcome = mutate(base, current?.revision ?? 0);
    if (current && outcome.library === base) return { stored: current, result: outcome.result };
    const stored = await putStoredLibrary(database, outcome.library, current?.revision ?? 0, ownerId, undefined, current);
    if (stored) return { stored, result: outcome.result };
  }
  throw new Error("世界书刚刚在另一台设备上更新，请重试一次");
}
