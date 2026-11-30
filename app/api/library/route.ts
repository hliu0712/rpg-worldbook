import { env } from "cloudflare:workers";
import { getMutationReceipt, getStoredLibrary, putStoredLibrary } from "../../../db/worldbook-store";
import { deleteWorldFromLibrary, normalizeLibrary, type SessionRecord, type World } from "../../../lib/worldbook";
import { apiErrorResponse, assertLocalAccess } from "../../../lib/http";

const MAX_LIBRARY_BYTES = 24_000_000;

export async function GET(request: Request) {
  if (!env.DB) return Response.json({ error: "云端数据库尚未就绪" }, { status: 503 });
  try {
    assertLocalAccess(request);
    const stored = await getStoredLibrary(env.DB);
    return Response.json(stored ?? { library: null, revision: 0, updatedAt: null }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  if (!env.DB) return Response.json({ error: "云端数据库尚未就绪" }, { status: 503 });
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_LIBRARY_BYTES) return Response.json({ error: "世界书超过 24 MB，请先精简原始记录" }, { status: 413 });

  try {
    assertLocalAccess(request);
    const body = await request.text();
    if (new TextEncoder().encode(body).byteLength > MAX_LIBRARY_BYTES) {
      return Response.json({ error: "世界书超过 24 MB，请先精简原始记录" }, { status: 413 });
    }
    const payload = JSON.parse(body) as { library?: unknown; expected_revision?: unknown };
    const library = normalizeLibrary(payload.library);
    const expectedRevision = Number(payload.expected_revision);
    if (!library || !Number.isInteger(expectedRevision) || expectedRevision < 0) {
      return Response.json({ error: "世界书或版本号格式无效" }, { status: 400 });
    }
    const stored = await putStoredLibrary(env.DB, library, expectedRevision);
    if (!stored) {
      const current = await getStoredLibrary(env.DB);
      return Response.json({ error: "云端版本已更新", revision: current?.revision ?? 0 }, { status: 409 });
    }
    return Response.json(stored, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

// The editor sends only changed worlds and newly added sessions. The server
// reconstructs the authoritative library before its atomic, versioned write.
export async function PATCH(request: Request) {
  if (!env.DB) return Response.json({ error: "云端数据库尚未就绪" }, { status: 503 });
  try {
    assertLocalAccess(request);
    const body = await request.text();
    if (new TextEncoder().encode(body).byteLength > MAX_LIBRARY_BYTES) return Response.json({ error: "单次修改超过 24 MB，请缩短本次内容" }, { status: 413 });
    const patch = JSON.parse(body) as {
      expected_revision?: unknown; mutation_id?: unknown;
      worlds?: unknown; sessions?: unknown; active_world_id?: unknown;
    };
    if (!Number.isInteger(patch.expected_revision) || Number(patch.expected_revision) < 1 ||
      typeof patch.mutation_id !== "string" || patch.mutation_id.length < 8 || patch.mutation_id.length > 160 ||
      !Array.isArray(patch.worlds) || !Array.isArray(patch.sessions) ||
      !patch.worlds.every((item) => item && typeof item === "object" && typeof item.id === "string" && Array.isArray(item.entries)) ||
      !patch.sessions.every((item) => item && typeof item === "object" && typeof item.id === "string" && typeof item.worldId === "string") ||
      (patch.active_world_id !== undefined && typeof patch.active_world_id !== "string")) {
      return Response.json({ error: "增量写入参数无效" }, { status: 400 });
    }
    const digestBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
    const digest = Array.from(new Uint8Array(digestBytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const receipt = await getMutationReceipt(env.DB, patch.mutation_id);
    if (receipt) {
      if (receipt.digest !== digest) return Response.json({ error: "同一个写入标识对应了不同内容" }, { status: 409 });
      const current = await getStoredLibrary(env.DB);
      if (current?.revision !== receipt.revision) return Response.json({ error: "云端版本已更新", revision: current?.revision ?? 0 }, { status: 409 });
      return Response.json(request.headers.get("prefer") === "return=minimal"
        ? { revision: current.revision, updatedAt: current.updatedAt, already_applied: true }
        : { ...current, already_applied: true }, { headers: { "Cache-Control": "no-store" } });
    }
    const current = await getStoredLibrary(env.DB);
    if (!current || current.revision !== patch.expected_revision) {
      return Response.json({ error: "云端版本已更新", revision: current?.revision ?? 0 }, { status: 409 });
    }
    const incomingWorlds = patch.worlds as World[];
    const incomingSessions = patch.sessions as SessionRecord[];
    const existingWorlds = new Set(current.library.worlds.map((item) => item.id));
    const existingSessions = new Map(current.library.sessions.map((item) => [item.id, item.worldId]));
    const worldIds = new Set([...existingWorlds, ...incomingWorlds.map((item) => item.id)]);
    if (new Set(incomingWorlds.map((item) => item.id)).size !== incomingWorlds.length ||
      new Set(incomingSessions.map((item) => item.id)).size !== incomingSessions.length ||
      incomingWorlds.some((item) => current.library.deletedWorldIds?.includes(item.id)) ||
      incomingSessions.some((item) => !worldIds.has(item.worldId) || (existingSessions.has(item.id) && existingSessions.get(item.id) !== item.worldId))) {
      return Response.json({ error: "增量记录有重复或属于已删除世界" }, { status: 400 });
    }
    const changedWorlds = new Map(incomingWorlds.map((item) => [item.id, item]));
    const changedSessions = new Map(incomingSessions.map((item) => [item.id, item]));
    const merged = normalizeLibrary({
      ...current.library,
      activeWorldId: patch.active_world_id ?? current.library.activeWorldId,
      worlds: [...current.library.worlds.map((item) => changedWorlds.get(item.id) ?? item), ...incomingWorlds.filter((item) => !existingWorlds.has(item.id))],
      sessions: [...current.library.sessions.map((item) => changedSessions.get(item.id) ?? item), ...incomingSessions.filter((item) => !current.library.sessions.some((old) => old.id === item.id))],
    });
    if (!merged || merged.worlds.length !== worldIds.size || merged.activeWorldId !== (patch.active_world_id ?? current.library.activeWorldId)) {
      return Response.json({ error: "增量记录内容无效" }, { status: 400 });
    }
    const saved = await putStoredLibrary(env.DB, merged, current.revision, undefined, { id: patch.mutation_id, digest }, current);
    if (!saved) return Response.json({ error: "云端版本已更新", revision: (await getStoredLibrary(env.DB))?.revision ?? 0 }, { status: 409 });
    return Response.json(request.headers.get("prefer") === "return=minimal"
      ? { revision: saved.revision, updatedAt: saved.updatedAt }
      : saved, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(request: Request) {
  if (!env.DB) return Response.json({ error: "云端数据库尚未就绪" }, { status: 503 });
  try {
    assertLocalAccess(request);
    const payload = await request.json() as { world_id?: unknown; expected_revision?: unknown };
    if (typeof payload.world_id !== "string" || !payload.world_id || !Number.isInteger(payload.expected_revision) || Number(payload.expected_revision) < 1) {
      return Response.json({ error: "世界 ID 或版本号格式无效" }, { status: 400 });
    }
    const current = await getStoredLibrary(env.DB);
    if (!current) return Response.json({ error: "云端世界书不存在" }, { status: 404 });
    if (current.revision !== payload.expected_revision) return Response.json({ error: "云端版本已更新，请刷新后重试", revision: current.revision }, { status: 409 });
    if (!current.library.worlds.some((world) => world.id === payload.world_id)) return Response.json({ error: "找不到目标世界，请刷新后重试" }, { status: 404 });
    if (current.library.worlds.length <= 1) return Response.json({ error: "至少需要保留一个世界" }, { status: 400 });
    const next = deleteWorldFromLibrary(current.library, payload.world_id);
    const stored = await putStoredLibrary(env.DB, next, current.revision, undefined, undefined, current);
    if (!stored) return Response.json({ error: "云端版本已更新，请刷新后重试" }, { status: 409 });
    return Response.json(stored, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
