// Drafts are non-authoritative and never enter world snapshots.
const owner = "site-owner";
type Row = { id:string; world_id:string; mutation_id:string; payload:string; payload_digest:string; diagnostics:string; version:number; status:string; created_at:string; updated_at:string };
export async function listDrafts(db:D1Database, worldId:string) {
  return (await db.prepare("SELECT id, world_id, mutation_id, version, status, created_at, updated_at, json_extract(payload,'$.expected_branch_id') AS branch, json_extract(payload,'$.expected_checkpoint_id') AS base, substr(json_extract(payload,'$.current_scene'),1,96) AS scene FROM worldbook_save_drafts WHERE owner_id = ? AND world_id = ? AND status != 'committed' ORDER BY updated_at DESC LIMIT 8").bind(owner,worldId).all<Pick<Row,"id"|"world_id"|"mutation_id"|"version"|"status"|"created_at"|"updated_at"> & { branch: string | null; base: string | null; scene: string | null }>()).results;
}
export async function readDraft(db:D1Database,id:string):Promise<Row|null> {
  return db.prepare("SELECT * FROM worldbook_save_drafts WHERE owner_id = ? AND id = ?").bind(owner,id).first<Row>();
}
export async function stageDraft(db:D1Database,worldId:string,mutationId:string,payload:unknown,diagnostics:unknown,digest:string) {
  const prior=await db.prepare("SELECT * FROM worldbook_save_drafts WHERE owner_id = ? AND mutation_id = ?").bind(owner,mutationId).first<Row>();
  if (prior && prior.world_id !== worldId) return { draft_saved: false, draft_error: "id_conflict" };
  if(prior) return {draft_saved:true,draft_id:prior.id,draft_version:prior.version,draft_status:prior.status, retained_original:prior.payload_digest!==digest};
  const raw=JSON.stringify(payload);
  if(new TextEncoder().encode(raw).length>1_500_000) return {draft_saved:false,draft_error:"draft_too_large"};
  const id=`draft-${crypto.randomUUID()}`,now=new Date().toISOString();
  await db.prepare("INSERT OR IGNORE INTO worldbook_save_drafts (id, owner_id, world_id, mutation_id, payload, payload_digest, diagnostics, version, status, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?, ? WHERE (SELECT COUNT(*) FROM worldbook_save_drafts WHERE owner_id = ? AND status != 'committed') < 32 AND (SELECT COUNT(*) FROM worldbook_save_drafts WHERE owner_id = ? AND world_id = ? AND status != 'committed') < 8").bind(id,owner,worldId,mutationId,raw,digest,JSON.stringify(diagnostics),now,now,owner,owner,worldId).run();
  const saved=await db.prepare("SELECT * FROM worldbook_save_drafts WHERE owner_id = ? AND mutation_id = ?").bind(owner,mutationId).first<Row>();
  if (saved && saved.world_id !== worldId) return { draft_saved: false, draft_error: "id_conflict" };
  return saved?{draft_saved:true,draft_id:saved.id,draft_version:saved.version,draft_status:saved.status}:{draft_saved:false,draft_error:"draft_capacity_reached"};
}
export async function reviseDraft(db:D1Database,id:string,version:number,payload:unknown,digest:string) {
  const result=await db.prepare("UPDATE worldbook_save_drafts SET payload = ?, payload_digest = ?, diagnostics = '[]', version = version + 1, updated_at = ? WHERE owner_id = ? AND id = ? AND version = ? AND status = 'pending'").bind(JSON.stringify(payload),digest,new Date().toISOString(),owner,id,version).run();
  return result.meta.changes===1;
}
export async function claimDraft(db:D1Database,id:string,version:number) {
  const result=await db.prepare("UPDATE worldbook_save_drafts SET status = 'submitting' WHERE owner_id = ? AND id = ? AND version = ? AND status = 'pending'").bind(owner,id,version).run();
  return result.meta.changes===1;
}
export async function finishDraft(db:D1Database,worldId:string,mutationId:string,committed:boolean) {
  await db.prepare(committed?"UPDATE worldbook_save_drafts SET status = 'committed', payload = '{}', diagnostics = '[]', updated_at = ? WHERE owner_id = ? AND world_id = ? AND mutation_id = ?":"UPDATE worldbook_save_drafts SET status = 'pending', updated_at = ? WHERE owner_id = ? AND world_id = ? AND mutation_id = ? AND status = 'submitting'").bind(new Date().toISOString(),owner,worldId,mutationId).run();
}
