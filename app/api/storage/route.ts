import { archiveBatch, withArchive } from "../../../db/checkpoint-archive";
import { env } from "cloudflare:workers";
import { storageStatus, historyPage } from "../../../db/storage-status";
import { assertLocalAccess, apiErrorResponse } from "../../../lib/http";
export async function GET(request:Request) {
  try {
    assertLocalAccess(request);
    if(!env.DB) return Response.json({error:"云端数据库尚未就绪"},{status:503});
    const url=new URL(request.url), world_id=url.searchParams.get("world_id");
    const data=world_id?await historyPage(env.DB,{world_id,session_id:url.searchParams.get("session_id")??undefined,query:url.searchParams.get("query")??"",offset:Math.max(0,Number(url.searchParams.get("offset"))||0),limit:Math.min(url.searchParams.has("session_id")?16000:50,Math.max(1,Number(url.searchParams.get("limit"))||20)),expected_revision:url.searchParams.has("expected_revision")?Number(url.searchParams.get("expected_revision")):undefined}):await storageStatus(env.DB);
    return Response.json(data,{headers:{"Cache-Control":"no-store"}});
  } catch(error) {return apiErrorResponse(error);}
}

export async function POST(request:Request) {
  try {
    assertLocalAccess(request);
    if (!env.DB) return Response.json({error:"数据库未就绪"},{status:503});
    const {after=""}=await request.json() as {after?:string};
    if(typeof after!=="string" || after.length>600) return Response.json({error:"无效游标"},{status:400});
    const result=await withArchive(env.BUCKET,undefined,()=>archiveBatch(env.DB!,after,8));
    return Response.json(result,{headers:{"Cache-Control":"no-store"}});
  } catch(error) {return apiErrorResponse(error);}
}
