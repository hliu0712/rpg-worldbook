import { decodeStoredJson } from "../lib/storage-codec";
import { OWNER_SCOPE } from "./worldbook-store";

type Part = {part_index:number;payload:string};
async function record(db:D1Database,kind:string,id:string) {
  const rows=(await db.prepare("SELECT part_index, payload FROM worldbook_parts WHERE owner_id = ? AND kind = ? AND item_id = ? ORDER BY part_index").bind(OWNER_SCOPE,kind,id).all<Part>()).results;
  if(!rows.length) return null;
  rows.forEach((part,i)=>{if(part.part_index!==i) throw new Error("历史记录缺少分片");});
  return JSON.parse(await decodeStoredJson(rows.map(part=>part.payload).join("")));
}
// Scan one bounded page in HEAD order (newest first). Offsets refer to the
// original UTF-16 text, so the existing session reader can reproduce each quote.
async function searchSourcePage(db:D1Database, worldId:string, visible:Set<string>, query:string, offset:number, limit:number, revision:number) {
  const ids = [...visible].reverse();
  const selected = ids.slice(offset, offset + Math.min(limit, 8));
  const items = [];
  for (const id of selected) {
    const session = await record(db, "session", id);
    if (session?.worldId !== worldId || session.id !== id || typeof session.rawText !== "string") {
      return {status:"source_unavailable", session_id:id, message:"这条记录的原文无法核实，请检查存档。"};
    }
    const body:string = session.rawText;
    const match = body.indexOf(query);
    if (match < 0) continue;
    const start = Math.max(0, match - 60);
    const end = Math.min(body.length, match + query.length + 100);
    items.push({
      id, title:session.title, summary:body.slice(start, end), excerpt_start:start, match_offset:match,
      read_call:{tool:"read_story_history", arguments:{world_id:worldId, session_id:id, offset:start, limit:2000, expected_revision:revision}},
    });
  }
  const scanned = offset + selected.length;
  return {status:"ok", items, search_scope:"source", scanned_count:selected.length,
    visible_count:ids.length, scan_complete:scanned >= ids.length,
    next_offset:scanned < ids.length ? scanned : null};
}

// Guard both sides of dependent reads, including legacy-format fallbacks.
export async function historyPage(db:D1Database,args:{world_id:string;session_id?:string;query?:string;search_in?:"auto"|"source";offset?:number;limit?:number;expected_revision?:number}):Promise<Record<string,unknown>> {
  const before=await db.prepare("SELECT revision FROM worldbook_heads WHERE owner_id = ?").bind(OWNER_SCOPE).first<{revision:number}>();
  if(!before) return {status:"migration_pending",message:"此存档仍为旧格式；正常保存后即可使用分页目录。"};
  if(args.expected_revision!==undefined && args.expected_revision!==before.revision) return {status:"snapshot_changed",requires_refresh:true};
  const world=await record(db,"world",args.world_id);
  if(!world) return {status:"not_found"};
  const head=world.branches?.find((b:{id:string})=>b.id===world.activeBranchId)?.checkpoints.find((p:{id:string})=>p.id===world.branches.find((b:{id:string})=>b.id===world.activeBranchId).headId);
  if (world.branches?.length && !head) return {status:"requires_refresh",message:"当前世界线的存档点需要核对。"};
  const needsDirectory = !head || (!args.session_id && args.search_in !== "source");
  const directory = needsDirectory ? await record(db,"directory",args.world_id) : null;
  const keyword = (args.query ?? "").trim();
  if (!args.session_id && args.search_in === "source" && !keyword) return {status:"query_required",message:"请提供需要查找的原文关键词。"};
  if (!directory && !(head && (keyword || args.session_id))) {
    return {status:"migration_pending",message:"下次正常保存时建立目录。已登记世界线可以使用关键词查询原文。"};
  }
  const visible = new Set<string>(head?.sessionIds ?? directory.sessionIds);
  const offset=args.offset??0,limit=args.limit??20,q=keyword.normalize("NFKC").toLowerCase();
  let result:Record<string,unknown>;
  if(args.session_id) {
    if(!visible.has(args.session_id)||(directory && !directory.sessionIds.includes(args.session_id))) return {status:"not_found"};
    const session=await record(db,"session",args.session_id);
    if(!session||session.worldId!==args.world_id) return {status:"not_found"};
    const text=session.rawText??"",end=Math.min(text.length,offset+limit);
    result={status:"ok",session_id:session.id,title:session.title,text:text.slice(offset,end),total_chars:text.length,next_offset:end<text.length?end:null};
  } else {
    const items=(directory?.sessions??[]).filter((item:{id:string;title:string;summary?:string;createdAt:string})=>visible.has(item.id)&&(!q||`${item.title} ${item.summary??""}`.normalize("NFKC").toLowerCase().includes(q))).sort((a:{createdAt:string;id:string},b:{createdAt:string;id:string})=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id));
    if (keyword && (args.search_in === "source" || items.length === 0)) {
      result = await searchSourcePage(db, args.world_id, visible, keyword, offset, limit, before.revision);
    } else {
      result = {status:"ok", items:items.slice(offset,offset+limit), total_items:items.length,
        next_offset:offset+limit<items.length?offset+limit:null, search_scope:"catalog"};
    }
  }
  const after=await db.prepare("SELECT revision FROM worldbook_heads WHERE owner_id = ?").bind(OWNER_SCOPE).first<{revision:number}>();
  if(after?.revision!==before.revision) return {status:"snapshot_changed",requires_refresh:true};
  return {...result,source_revision:before.revision,authoritative:true};
}
export async function storageStatus(db:D1Database) {
  const records=(await db.prepare("SELECT kind, COUNT(DISTINCT item_id) AS records, COUNT(*) AS parts, SUM(LENGTH(CAST(payload AS BLOB))) AS bytes FROM worldbook_parts WHERE owner_id = ? GROUP BY kind").bind(OWNER_SCOPE).all<{kind:string;records:number;parts:number;bytes:number}>()).results;
  const pending=await db.prepare("SELECT COUNT(*) AS drafts FROM worldbook_save_drafts WHERE owner_id = ? AND status != 'committed'").bind(OWNER_SCOPE).first<{drafts:number}>();
  const buffers=await db.prepare("SELECT COUNT(*) AS buffers, COALESCE(SUM(char_count),0) AS chars FROM worldbook_autosave_buffers WHERE owner_id = ? AND status IN ('collecting','submitting')").bind(OWNER_SCOPE).first<{buffers:number;chars:number}>();
  const archive=await db.prepare("SELECT COUNT(DISTINCT item_id) AS checkpoints, COALESCE(SUM(CAST(substr(payload,72) AS INTEGER)),0) AS bytes FROM worldbook_parts WHERE owner_id=? AND kind='checkpoint' AND payload LIKE 'r2:v1:%'").bind(OWNER_SCOPE).first<{checkpoints:number;bytes:number}>();
  return {archive_checkpoints:archive?.checkpoints??0,archive_bytes:archive?.bytes??0,stored_bytes:records.reduce((sum,row)=>sum+row.bytes,0),records,pending_drafts:pending?.drafts??0,pending_buffers:buffers?.buffers??0,pending_chars:buffers?.chars??0,quota_bytes:null,quota_note:"显示本应用记录的实际分片体量，不是数据库剩余额度或运行内存。",history_separated:records.some(row=>row.kind==="checkpoint"),checked_at:new Date().toISOString()};
}
