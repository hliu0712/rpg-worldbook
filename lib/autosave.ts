import { listAutosaveBuffers, bufferDue, type AutosaveBuffer } from "../db/autosave-buffer";
import type { LibraryData } from "./worldbook";

export async function autosaveOverview(db: D1Database, library: LibraryData, worldId: string, branchId: string | null, handoff = false) {
  const receipts = new Map(library.sessions.filter((session) => session.worldId === worldId).map((session) => [session.id, session.automaticRequestDigest]));
  const buffers = (await listAutosaveBuffers(db, worldId)).filter((buffer) => buffer.turn_count > 0 && !(buffer.submission_digest && receipts.get(`session-${buffer.mutation_id}`) === buffer.submission_digest));
  return { authoritative: false, pending_count: buffers.length,
    ...(buffers.length ? { buffers: buffers.map((buffer) => ({ buffer_id: buffer.id, version: buffer.version,
      pending_turns: buffer.turn_count, status: buffer.status, branch_id: buffer.branch_id,
      needs_restore: handoff && buffer.branch_id === branchId && buffer.status === "collecting" && !bufferDue(buffer),
      should_flush: buffer.branch_id === branchId && (buffer.status === "submitting" || bufferDue(buffer)),
      next_call: buffer.branch_id === branchId ? { tool: "prepare_autosave", arguments: { world_id: worldId, buffer_id: buffer.id, reason: handoff ? "window_handoff" : "event" } } : null })),
      instruction: "缓冲原文未入正史；仅处理当前分支。新窗口先读取待存草稿再续玩；未出现事件结果不因换窗口归档，其他分支不自动重放。" } : {}) };
}
export function bufferReceipt(buffer: AutosaveBuffer) {
  return { buffer_id: buffer.id, buffer_version: buffer.version, mutation_id: buffer.mutation_id,
    pending_turns: buffer.turn_count, should_flush: buffer.status === "collecting" && bufferDue(buffer) };
}

export function autosaveReadGate<T extends { ready_for_play: boolean }>(overview: Awaited<ReturnType<typeof autosaveOverview>>, branchId: string | null, enabled: boolean, automaticRead?: T) {
  const pending = enabled ? (overview.buffers ?? []).filter((buffer) => buffer.branch_id === branchId && (buffer.should_flush || buffer.needs_restore) && buffer.next_call) : [];
  const status = pending.some((buffer) => buffer.should_flush) ? "needs_autosave" : "needs_draft_read";
  return pending.length ? { status, ...(automaticRead ? { automatic_read: { ...automaticRead, ready_for_play: false } } : {}),
    read_workflow: { status, next_calls: pending.map((buffer) => buffer.next_call!), instruction: "先读当前分支草稿并对照HEAD去重。should_flush=false只恢复上下文，不提交正史；读取后prepare_turn补齐规则与相关记忆再继续。事件结果才自动归档，手动模式不自动执行。" } } : {};
}
