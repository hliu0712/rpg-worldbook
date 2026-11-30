import type { StoryEvent } from "../lib/worldbook";
const OWNER = "site-owner";
export type AutosaveBuffer = {
  id: string; world_id: string; branch_id: string; base_checkpoint_id: string; base_read_version: string;
  mutation_id: string; status: string; version: number; turn_count: number; char_count: number; has_boundary: number;
  submission_digest: string | null; submission_payload: string | null;
};
type Turn = { turn_id: string; world_id: string; buffer_id: string; digest: string; raw_text: string; sequence: number; boundary_json?: string | null };
export async function readAutosaveTurn(db: D1Database, turnId: string) {
  return db.prepare("SELECT * FROM worldbook_autosave_turns WHERE owner_id = ? AND turn_id = ?").bind(OWNER, turnId).first<Turn>();
}
export type BufferedTurnInput = { world_id: string; branch_id: string; checkpoint_id: string; read_version: string;
  turn_id: string; raw_text: string; digest: string; boundary?: { kind: string; outcome: string; event_status?: "ongoing" | "resolved" }; event_id?: string };
export const bufferDue = (buffer: AutosaveBuffer) => !!buffer.has_boundary;

export async function readAutosaveBuffer(db: D1Database, id: string) {
  return db.prepare("SELECT * FROM worldbook_autosave_buffers WHERE owner_id = ? AND id = ?").bind(OWNER, id).first<AutosaveBuffer>();
}
export async function activeAutosaveBuffer(db: D1Database, worldId: string, branchId: string) {
  return db.prepare("SELECT * FROM worldbook_autosave_buffers WHERE owner_id = ? AND active_slot = ?").bind(OWNER, JSON.stringify([worldId, branchId])).first<AutosaveBuffer>();
}
export async function listAutosaveBuffers(db: D1Database, worldId: string) {
  return (await db.prepare("SELECT id, branch_id, base_checkpoint_id, mutation_id, status, version, turn_count, char_count, has_boundary, submission_digest FROM worldbook_autosave_buffers WHERE owner_id = ? AND world_id = ? AND active_slot IS NOT NULL ORDER BY updated_at DESC LIMIT 8").bind(OWNER, worldId).all<AutosaveBuffer>()).results;
}
export async function autosaveSource(db: D1Database, bufferId: string) {
  const turns = (await db.prepare("SELECT turn_id, raw_text, sequence, source_checkpoint_id, source_read_version, boundary_json FROM worldbook_autosave_turns WHERE owner_id = ? AND buffer_id = ? ORDER BY sequence").bind(OWNER, bufferId).all<Turn>()).results;
  const events: StoryEvent[] = turns.flatMap((turn) => {
    const mark = turn.boundary_json ? JSON.parse(turn.boundary_json) : null;
    return mark ? [{ event_id: mark.event_id ?? turn.turn_id, source_turn_id: turn.turn_id,
      status: mark.outcome ? mark.event_status ?? "resolved" : "ongoing",
      ...(mark.outcome ? { kind: mark.kind, evidence: mark.outcome } : {}) }] : [];
  });
  const last = new Map(events.map((event, index) => [event.event_id, index]));
  return { raw_text: turns.map((turn) => turn.raw_text).join("\n\n"), turn_ids: turns.map((turn) => turn.turn_id), events: events.filter((event, index) => event.evidence || last.get(event.event_id) === index) };
}

// Counter CAS and turn insertion are one transaction. A losing writer cannot
// append under another writer's lease or count a duplicate turn twice.
export async function appendAutosaveTurn(db: D1Database, input: BufferedTurnInput) {
  const replay = async () => {
    const turn = await db.prepare("SELECT * FROM worldbook_autosave_turns WHERE owner_id = ? AND turn_id = ?").bind(OWNER, input.turn_id).first<Turn>();
    if (!turn) return null;
    if (turn.world_id !== input.world_id || turn.digest !== input.digest) return { status: "turn_id_conflict", source_saved: false };
    return { status: "already_buffered", source_saved: true, buffer: await readAutosaveBuffer(db, turn.buffer_id) };
  };
  const prior = await replay();
  if (prior) return prior;
  const now = new Date().toISOString(), slot = JSON.stringify([input.world_id, input.branch_id]);
  let buffer = await activeAutosaveBuffer(db, input.world_id, input.branch_id);
  if (!buffer) {
    const uuid = crypto.randomUUID();
    await db.prepare("INSERT OR IGNORE INTO worldbook_autosave_buffers (id, owner_id, world_id, branch_id, base_checkpoint_id, base_read_version, mutation_id, active_slot, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM worldbook_autosave_buffers WHERE owner_id = ? AND active_slot IS NOT NULL) < 32 AND (SELECT COUNT(*) FROM worldbook_autosave_buffers WHERE owner_id = ? AND world_id = ? AND active_slot IS NOT NULL) < 8")
      .bind(`asbuf-${uuid}`, OWNER, input.world_id, input.branch_id, input.checkpoint_id, input.read_version, `autosave-${uuid}`, slot, now, now, OWNER, OWNER, input.world_id).run();
    buffer = await activeAutosaveBuffer(db, input.world_id, input.branch_id);
    if (!buffer) return { status: "buffer_capacity_reached", source_saved: false };
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    if (buffer.status !== "collecting") return { status: "commit_status_required", source_saved: false, buffer };
    const chars = input.raw_text.length + (buffer.turn_count ? 2 : 0);
    if (buffer.char_count + chars > 200000) return { status: "buffer_full", source_saved: false, buffer };
    const token = crypto.randomUUID();
    try {
      const results = await db.batch([
        db.prepare("UPDATE worldbook_autosave_buffers SET version = version + 1, turn_count = turn_count + 1, char_count = char_count + ?, has_boundary = MAX(has_boundary, ?), write_token = ?, updated_at = ? WHERE owner_id = ? AND id = ? AND version = ? AND status = 'collecting'")
          .bind(chars, input.boundary ? 1 : 0, token, now, OWNER, buffer.id, buffer.version),
        db.prepare("INSERT INTO worldbook_autosave_turns (owner_id, turn_id, world_id, buffer_id, sequence, raw_text, digest, source_checkpoint_id, source_read_version, boundary_json, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM worldbook_autosave_buffers WHERE owner_id = ? AND id = ? AND write_token = ?)")
          .bind(OWNER, input.turn_id, input.world_id, buffer.id, buffer.version + 1, input.raw_text, input.digest, input.checkpoint_id, input.read_version, input.boundary || input.event_id ? JSON.stringify({ ...input.boundary, ...(input.event_id ? { event_id: input.event_id } : {}) }) : null, now, OWNER, buffer.id, token),
      ]);
      if (results[0].meta.changes === 1) return { status: "buffered", source_saved: true, buffer: await readAutosaveBuffer(db, buffer.id) };
    } catch (error) {
      const duplicate = await replay();
      if (duplicate) return duplicate;
      throw error;
    }
    const duplicate = await replay();
    if (duplicate) return duplicate;
    buffer = (await readAutosaveBuffer(db, buffer.id))!;
  }
  return { status: "buffer_busy", source_saved: false, buffer };
}

// Freeze the exact extraction before any canon write. New turns cannot mutate
// this batch; an unknown outcome can only retry this persisted submission.
export async function freezeAutosaveBuffer(db: D1Database, id: string, version: number, digest: string, payload: unknown) {
  const raw = JSON.stringify(payload);
  if (new TextEncoder().encode(raw).length > 1500000) return false;
  const result = await db.prepare("UPDATE worldbook_autosave_buffers SET status = 'submitting', submission_digest = ?, submission_payload = ?, updated_at = ? WHERE owner_id = ? AND id = ? AND version = ? AND status = 'collecting'")
    .bind(digest, raw, new Date().toISOString(), OWNER, id, version).run();
  if (result.meta.changes === 1) return true;
  const current = await readAutosaveBuffer(db, id);
  return current?.status === "submitting" && current.version === version && current.submission_digest === digest;
}
export async function releaseAutosaveBuffer(db: D1Database, id: string, digest: string) {
  await db.prepare("UPDATE worldbook_autosave_buffers SET status = 'collecting', submission_digest = NULL, submission_payload = NULL, updated_at = ? WHERE owner_id = ? AND id = ? AND status = 'submitting' AND submission_digest = ?")
    .bind(new Date().toISOString(), OWNER, id, digest).run();
}
export async function closeAutosaveBuffer(db: D1Database, id: string, digest: string, status: "committed" | "no_changes" = "committed") {
  await db.batch([
    db.prepare("UPDATE worldbook_autosave_buffers SET status = ?, active_slot = NULL, submission_payload = NULL, updated_at = ? WHERE owner_id = ? AND id = ? AND status = 'submitting' AND submission_digest = ?")
      .bind(status, new Date().toISOString(), OWNER, id, digest),
    db.prepare("UPDATE worldbook_autosave_turns SET raw_text = '' WHERE owner_id = ? AND buffer_id = ? AND EXISTS (SELECT 1 FROM worldbook_autosave_buffers WHERE owner_id = ? AND id = ? AND status = 'committed' AND active_slot IS NULL AND submission_digest = ?)")
      .bind(OWNER, id, OWNER, id, digest),
  ]);
}

export async function excludeAutosaveBuffer(db: D1Database, id: string, version: number) {
  await db.batch([
    db.prepare("UPDATE worldbook_autosave_buffers SET status = 'excluded', active_slot = NULL, submission_payload = NULL, updated_at = ? WHERE owner_id = ? AND id = ? AND version = ? AND status = 'collecting'")
      .bind(new Date().toISOString(), OWNER, id, version),
    db.prepare("UPDATE worldbook_autosave_turns SET raw_text = '' WHERE owner_id = ? AND buffer_id = ? AND EXISTS (SELECT 1 FROM worldbook_autosave_buffers WHERE owner_id = ? AND id = ? AND version = ? AND status = 'excluded')")
      .bind(OWNER, id, OWNER, id, version),
  ]);
  const current = await readAutosaveBuffer(db, id);
  return current?.status === "excluded" && current.version === version;
}
