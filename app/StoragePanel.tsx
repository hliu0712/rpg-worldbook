"use client";

import { useLanguage } from "./language";
import {useEffect,useState,useRef} from "react";
type Status={archive_checkpoints?:number;archive_bytes?:number;stored_bytes:number;pending_drafts:number;pending_buffers:number;pending_chars:number;history_separated:boolean;records:{kind:string;records:number}[]};
type Page={status:string;items?:{id:string;title:string;summary?:string;excerpt_start?:number}[];search_scope?:string;scan_complete?:boolean;scanned_count?:number;text?:string;next_offset?:number|null;source_revision?:number;message?:string};
export default function StoragePanel({worldId}:{worldId:string}) {
  const { t } = useLanguage();
  const requestId=useRef(0);
  const [refresh,setRefresh]=useState(0);
  const [status,setStatus]=useState<Status|null>(null),[error,setError]=useState(""),[query,setQuery]=useState(""),[page,setPage]=useState<Page|null>(null),[busy,setBusy]=useState(false),[source,setSource]=useState("");
  useEffect(()=>{const controller=new AbortController();void fetch("/api/storage",{signal:controller.signal}).then(async response=>{if(!response.ok)throw new Error(t("暂时无法读取容量信息"));setStatus(await response.json());}).catch(error=>{if(error.name!=="AbortError")setError(error.message);});return()=>controller.abort();},[worldId,refresh]);
  useEffect(()=>{requestId.current++;setPage(null);setSource("");},[worldId]);
  async function load(offset=0,sessionId="",revision?:number) {
    const current=++requestId.current;setBusy(true);setError("");
    try {
      const params=new URLSearchParams({world_id:worldId,query,offset:String(offset),limit:sessionId?"8000":"10"});
      if(sessionId)params.set("session_id",sessionId);if(revision!==undefined)params.set("expected_revision",String(revision));
      const response=await fetch("/api/storage?"+params);if(!response.ok)throw new Error(t("历史读取失败，请重试"));
      const result:Page=await response.json();if(current!==requestId.current)return;setPage(result);setSource(sessionId);
    }catch(error){setError(error instanceof Error?error.message:t("读取失败"));}finally{setBusy(false);}
  }
  return <section className="backup-card storage-capacity"><h3>{t("容量与历史档案")}</h3><a href="/archive">{t("归档历史快照")}</a>{status?<><p>{t("D1 存档分片")}<strong>{(status.stored_bytes/1048576).toFixed(2)} MiB</strong> · {status.records.find(record=>record.kind==="checkpoint")?.records??0} {t("份独立历史快照")}</p><p>{t("R2 已归档")} {status.archive_checkpoints??0} {t("份快照，共")} {((status.archive_bytes??0)/1048576).toFixed(2)} MiB。</p><p>{status.history_separated?t("已启用历史快照独立存储"):t("旧格式兼容中，下次正常保存时建立独立快照")}</p><p>{t("待处理：")} {status.pending_drafts} {t("份草稿、")} {status.pending_buffers} {t("批缓冲（")}{status.pending_chars.toLocaleString()} {t("字符）。草稿与缓冲不等于正式存档。")}</p><small>{t("体量仅统计应用存储分片；平台剩余额度与运行内存未知，不显示虚假的剩余百分比。")}</small></>:<p>{error?t("容量信息暂不可用"):t("正在读取容量信息…")}</p>}{!status&&error&&<button onClick={()=>{setError("");setRefresh(value=>value+1);}}>{t("重试读取容量")}</button>}<form onSubmit={event=>{event.preventDefault();void load();}}><label>{t("历史目录关键词")}<input value={query} onChange={event=>{requestId.current++;setQuery(event.target.value);setPage(null);}} placeholder={t("人物、事件或赛季关键词")} /></label><button disabled={busy} type="submit">{t("查询历史目录")}</button></form>{error&&<p role="alert">{error}</p>}{page&&page.status!=="ok"&&<p>{page.message??(page.status==="snapshot_changed"?t("本地版本已变化，请重新查询。"):t("未找到记录。"))}</p>}{page?.search_scope==="source"&&<p>{t("本页已查")} {page.scanned_count} {t("条剧情原文")}</p>}{page?.items?.map(item=><button disabled={busy} key={item.id} onClick={()=>void load(item.excerpt_start??0,item.id,page.source_revision)}><strong>{item.title}</strong><small>{item.summary}</small></button>)}{page?.items?.length===0&&<p>{page.next_offset!=null?t("本页无匹配，可以继续查下一页。"):t("已查完当前范围，可换一个关键词。")}</p>}{page?.text!==undefined&&<div className="history-source"><button disabled={busy} onClick={()=>void load()}>{t("返回目录")}</button><p>{page.text}</p></div>}{typeof page?.next_offset==="number"&&<button disabled={busy} onClick={()=>void load(page.next_offset!,source,page.source_revision)}>{busy?t("读取中…"):t("读取下一页")}</button>}</section>;
}
