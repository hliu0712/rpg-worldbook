"use client";

import { LanguageSwitch, useLanguage } from "../language";
import {useState} from "react";

export default function ArchivePage() {
  const { t } = useLanguage();
  const [running,setRunning]=useState(false),[message,setMessage]=useState("");
  async function migrate() {
    setRunning(true);
    let after:string|null="", total=0;
    try {
      do {
        const response:Response=await fetch("/api/storage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({after})});
        const batch:{moved:number;next:string|null;error?:string}=await response.json();
        if(!response.ok) throw new Error(batch.error??t("归档失败"));
        total+=batch.moved; after=batch.next;
        setMessage(t("本次已核验并归档 {0} 份历史快照。", total));
      } while(after!==null);
      setMessage(t("已完成检查，本次归档 {0} 份。", total));
    } catch(error) {setMessage(error instanceof Error?error.message:t("归档中断，可重试"));}
    finally {setRunning(false);}
  }
  return <main className="guide-shell"><header className="guide-header"><a href="/">{t("返回世界书")}</a><LanguageSwitch /></header><h1>{t("历史快照归档")}</h1><p>{t("将旧快照复制到 R2，逐片读回校验后释放 D1 空间。各分支当前存档点保留在 D1。中断后可以继续。")}</p><button disabled={running} onClick={migrate}>{running?t("正在归档…"):t("归档历史快照")}</button><p role="status">{message}</p></main>;
}
