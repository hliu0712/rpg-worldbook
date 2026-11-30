import { AsyncLocalStorage } from "node:async_hooks";
import { storageDigest, decodeStoredJson } from "../lib/storage-codec";

export type ArchiveBucket = {
  get(key:string): Promise<{text():Promise<string>} | null>;
  put(key:string, value:string): Promise<unknown>;
};
const runtime = new AsyncLocalStorage<{bucket?:ArchiveBucket; defer?:(job:Promise<unknown>)=>void}>();
export function withArchive<T>(bucket:ArchiveBucket|undefined, defer:((job:Promise<unknown>)=>void)|undefined, run:()=>T) {
  return runtime.run({bucket,defer},run);
}
const prefix = "r2:v1:";
const owner = "site-owner";

async function loadPart(bucket:ArchiveBucket, hash:string) {
  const object = await bucket.get("checkpoints/v1/"+hash);
  if (!object) throw new Error("R2 历史分片缺失");
  const value = await object.text();
  if (await storageDigest(value) !== hash) throw new Error("R2 历史分片校验失败");
  return value;
}

export async function checkpointPayload(parts:string[]) {
  const result:string[] = [];
  for (const part of parts) {
    if (!part.startsWith(prefix)) { result.push(part); continue; }
    const match = /^r2:v1:([a-f0-9]{64}):(\d+)$/.exec(part);
    const bucket = runtime.getStore()?.bucket;
    if (!bucket || !match) throw new Error("历史归档暂不可用，请检查 R2 绑定或引用");
    result.push(await loadPart(bucket,match[1]));
  }
  return result.join("");
}

// Catalog changes invalidate the candidate list. Storage-only writes retain
// revision and part indices, so readers spanning migration can join either form.
export async function archiveBatch(db:D1Database, after="", limit=12, onlyId?:string) {
  const bucket = runtime.getStore()?.bucket;
  if (!bucket) throw new Error("R2 未绑定");
  const revision = (await db.prepare("SELECT revision FROM worldbook_heads WHERE owner_id = ?").bind(owner).first<{revision:number}>())?.revision;
  if (revision === undefined) return {moved:0,bytes:0,next:null};
  const candidates = onlyId ? [{item_id:onlyId}] : (await db.prepare("SELECT item_id FROM worldbook_parts WHERE owner_id=? AND kind='checkpoint' AND part_index=0 AND item_id>? AND payload NOT LIKE 'r2:v1:%' ORDER BY item_id LIMIT ?")
    .bind(owner,after,limit+1).all<{item_id:string}>()).results;
  const heads = new Map<string,Set<string>>();
  let moved=0, bytes=0;
  for (const {item_id:id} of candidates.slice(0,limit)) {
    const worldId=id.split("/")[0];
    if (!heads.has(worldId)) {
      const rows=(await db.prepare("SELECT payload FROM worldbook_parts WHERE owner_id=? AND kind='world' AND item_id=? ORDER BY part_index").bind(owner,worldId).all<{payload:string}>()).results;
      const world=rows.length ? JSON.parse(await decodeStoredJson(rows.map(x=>x.payload).join(""))) : null;
      if (world && world.id!==worldId) throw new Error("世界目录校验失败");
      heads.set(worldId,new Set((world?.branches??[]).map((b:{headId:string})=>worldId+"/"+b.headId)));
    }
    if (heads.get(worldId)!.has(id)) continue;
    // Fetch one bounded part at a time even for very large checkpoints.
    const updates:D1PreparedStatement[]=[];
    let size=0;
    for(let index=0;;index++) {
      const row=await db.prepare("SELECT payload FROM worldbook_parts WHERE owner_id=? AND kind='checkpoint' AND item_id=? AND part_index=?")
        .bind(owner,id,index).first<{payload:string}>();
      if (!row) break;
      if (row.payload.startsWith(prefix)) continue;
      const hash=await storageDigest(row.payload), length=new TextEncoder().encode(row.payload).byteLength;
      await bucket.put("checkpoints/v1/"+hash,row.payload);
      await loadPart(bucket,hash);
      size+=length;
      updates.push(db.prepare("UPDATE worldbook_parts SET payload=? WHERE owner_id=? AND kind='checkpoint' AND item_id=? AND part_index=? AND payload NOT LIKE 'r2:v1:%' AND EXISTS (SELECT 1 FROM worldbook_heads WHERE owner_id=? AND revision=?)")
        .bind(prefix+hash+":"+length,owner,id,index,owner,revision));
    }
    if(updates.length) {
      const committed=await db.batch(updates);
      if(committed.every(r=>r.meta.changes===1)){ moved++; bytes+=size; }
      else if ((await db.prepare("SELECT revision FROM worldbook_heads WHERE owner_id=?").bind(owner).first<{revision:number}>())?.revision!==revision) throw new Error("迁移期间发生存档，请从本批起点重试");
    }
  }
  return {moved,bytes,next:candidates.length>limit?candidates[limit-1].item_id:null};
}
export function archiveAfterWrite(db:D1Database,worldId:string,pointId:string) {
  const ctx=runtime.getStore();
  if(ctx?.bucket && ctx.defer) ctx.defer(archiveBatch(db,"",1,worldId+"/"+pointId).catch(err=>console.error("checkpoint archive deferred",String(err))));
}
