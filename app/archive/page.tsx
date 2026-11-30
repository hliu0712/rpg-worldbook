"use client";
import {useState} from "react";

export default function ArchivePage() {
  const [running,setRunning]=useState(false),[message,setMessage]=useState("");
  async function migrate() {
    setRunning(true);
    let after:string|null="", total=0;
    try {
      do {
        const response:Response=await fetch("/api/storage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({after})});
        const batch:{moved:number;next:string|null;error?:string}=await response.json();
        if(!response.ok) throw new Error(batch.error??"归档失败");
        total+=batch.moved; after=batch.next;
        setMessage(`本次已核验并归档 ${total} 份历史快照。`);
      } while(after!==null);
      setMessage(`已完成检查，本次归档 ${total} 份。`);
    } catch(error) {setMessage(error instanceof Error?error.message:"归档中断，可重试");}
    finally {setRunning(false);}
  }
  return <main className="guide-shell"><a href="/">返回世界书</a><h1>历史快照归档</h1><p>将旧快照复制到 R2，逐片读回校验后释放 D1 空间。各分支当前存档点保留在 D1。中断后可以继续。</p><button disabled={running} onClick={migrate}>{running?"正在归档…":"归档历史快照"}</button><p role="status">{message}</p></main>;
}
