import { APP_RELEASE, APP_VERSION } from "../lib/version";
import { WIDGET_TOOL_CALL_SCRIPT } from "./widget-tool-call";

export const ADVANCE_WIDGET_URI = `ui://worldbook/world-advance-v${APP_VERSION.split(".")[1]}.html`;

export const ADVANCE_WIDGET_HTML = String.raw`<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:light dark;--paper:#ffffff;--ink:#25483b;--muted:#60756a;--line:#dcebe2;--soft:#f5f7fa;--accent:#287e61}
*{box-sizing:border-box}body{margin:0;padding:8px;background:transparent;color:var(--ink);font:16px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
main{border:1px solid var(--line);border-radius:14px;background:var(--paper);overflow:hidden}header{padding:20px 24px;border-bottom:1px solid var(--line)}
h1{font-size:21px;margin:0 0 6px}h2{font-size:17px;margin:0 0 8px}p{margin:0;overflow-wrap:anywhere}.muted{color:var(--muted);font-size:14px}
#items{padding:16px 24px;display:grid;gap:12px}article{display:grid;grid-template-columns:22px minmax(0,1fr);gap:10px;border:1px solid var(--line);padding:15px;border-radius:9px}
article.terminal{border-color:#c89665}article strong{display:block}.details{display:grid;gap:5px;font-size:14px;color:var(--muted)}
input[type=checkbox]{width:18px;height:18px;margin:3px 0;accent-color:var(--accent)}
.review-details>summary{padding:16px 24px;border-top:1px solid var(--line);font-size:14px;font-weight:600;cursor:pointer}#time{padding:0 24px}
footer{padding:18px 24px;border-top:1px solid var(--line);display:flex;gap:16px;align-items:center;justify-content:space-between}
button{border:0;border-radius:8px;padding:11px 16px;background:var(--accent);color:#fff;font:600 14px/1.4 inherit;cursor:pointer}
button:disabled{opacity:.55;cursor:not-allowed}button:focus-visible,input:focus-visible{outline:3px solid #aac3a2;outline-offset:2px}
#status{font-size:14px;color:var(--muted)}.error{color:#a35b17!important}.success{color:#207c67!important}
@media(prefers-color-scheme:dark){:root{--paper:#202329;--ink:#edf0f5;--muted:#a6afbd;--line:#3a414c;--soft:#292e37}}
@media(max-width:520px){header,#items,footer{padding:16px}footer{flex-direction:column;align-items:stretch}button{min-height:44px}}
</style></head>
<body><main><header><h1 id="title">正在读取幕后推进…</h1></header>
<details class="review-details"><summary>展开审核内容（含幕后结果与 GM 暗档）</summary><p class="muted" id="time">审核卡 ${APP_RELEASE}</p><section id="items"></section></details><footer><p id="status" role="status">只会写入勾选的结果；即使进度满格，也不自动判定成功。</p><button id="commit" disabled>确认推进时间</button></footer></main>
<script>(function(){
${WIDGET_TOOL_CALL_SCRIPT}
var state={review:null,payload:null,busy:false,complete:false,attempt:null,pending:new Map(),nextId:1};
var title=document.getElementById("title"),time=document.getElementById("time"),items=document.getElementById("items");
var commit=document.getElementById("commit"),status=document.getElementById("status");
function set(node,value){node.textContent=String(value==null?"":value)}
function bridge(method,params){return requestWidgetBridge(state,method,params);}
window.addEventListener("message",function(event){
 receiveWidgetMessage(state,event,accept);
});
function accept(result){
 if(!result)return;var output=result.structuredContent||result,meta=result._meta||{};
 if(output.structuredContent)output=output.structuredContent;
 if(state.busy||state.attempt||state.complete)return;
 if(output.review)state.review=output.review;
 if(output.commit_payload)state.payload=output.commit_payload;
 if(meta.commit_payload)state.payload=meta.commit_payload;
 if(!state.review)return;
 var r=state.review;set(title,r.world_name+" · 幕后推进");set(commit,r.source_session_id?"确认事件响应":"确认推进时间");
 set(time,r.source_session_id ? "响应已保存事件；保持当前世界时间："+(r.clock_before&&r.clock_before.label||"开局") : "从 "+(r.clock_before&&r.clock_before.label||"开局")+" 推进 "+r.ticks+" "+({scene:"场景",day:"天",week:"周",month:"月"}[r.unit]||r.unit)+"；新时间："+r.label);
 items.replaceChildren();
 if(!(r.outcomes||[]).length){var empty=document.createElement("p");set(empty,"本次只推进时间，没有提议幕后结果。");items.append(empty)}
 (r.outcomes||[]).forEach(function(outcome,index){
  var card=document.createElement("article");if(outcome.outcome==="completed"||outcome.outcome==="failed")card.className="terminal";
  var checkbox=document.createElement("input");checkbox.type="checkbox";checkbox.checked=card.className!=="terminal";
  checkbox.setAttribute("aria-label","确认"+(r.agendas[index]&&r.agendas[index].actor||"计划")+"的结果");
  checkbox.dataset.index=String(index);
  var body=document.createElement("div"),name=document.createElement("h2"),description=document.createElement("p"),details=document.createElement("div");
  details.className="details";
  var agenda=r.agendas[index]||{};
  set(name,(agenda.actor||"行动者")+" → "+(agenda.objective||"目标"));
  set(description,outcome.description);
  var newProgress=Math.max(0,Math.min(6,(agenda.progress||0)+outcome.progress_delta));
  var outcomeLabel={progress:"推进",setback:"受挫",stalled:"僵持",completed:"完成",failed:"失败"}[outcome.outcome]||outcome.outcome;
  var cause=document.createElement("span");set(cause,"结果："+outcomeLabel+" · 进度："+(agenda.progress||0)+"/6 → "+newProgress+"/6");
  var reason=document.createElement("span");set(reason,"依据："+(outcome.causes||[]).join("；"));
  var visibility=document.createElement("span");set(visibility,outcome.visibility==="gm_only"?"GM 暗档 · 知情者："+((outcome.known_by||[]).join("、")||"暂无"):"玩家可见");
  details.append(cause,reason,visibility);body.append(name,description,details);card.append(checkbox,body);items.append(card);
 });
 commit.disabled=false;
}
commit.addEventListener("click",async function(){
 if(state.busy||state.complete)return;
 if(!state.review||!state.payload){status.className="error";set(status,"缺少提交参数，请重新生成推演卡。");return}
 if(!state.attempt){
  var selected=new Set(Array.from(items.querySelectorAll("input[type=checkbox]:checked")).map(function(input){return Number(input.dataset.index)}));
  if(state.payload.source_session_id&&!selected.size){status.className="error";set(status,"尚未勾选任何结果，本次未写入。");return}
  state.attempt=JSON.parse(JSON.stringify(Object.assign({},state.payload,{outcomes:state.payload.outcomes.filter(function(_,index){return selected.has(index)})})));
 }
 state.busy=true;commit.disabled=true;items.querySelectorAll("input").forEach(function(input){input.disabled=true});
 set(commit,"正在保存…");set(status,"正在写入并读回校验。");
 try{
  var result=await callWidgetTool("commit_world_advance",state.attempt,bridge);
  if(result&&result.isError)throw new Error(result.content&&result.content[0]&&result.content[0].text||"写入失败");
  var output=result&&(result.structuredContent||result);
  if(!output||output.verified!==true)throw new Error("未收到读回校验，请重试同一张卡");
  state.complete=true;state.busy=false;status.className="success";
  set(status,output.already_committed?"这次推进此前已写入，没有重复结算。":(state.payload.source_session_id?"事件响应已保存；世界时间未额外推进。":"时间与 "+output.event_count+" 项幕后事件已保存。"));
  set(commit,"已推进");
  if(output.handoff)bridge("ui/update-model-context",{content:[{type:"text",text:"Worldbook已验证的幕后交接（GM）："+JSON.stringify(output.handoff)}]}).catch(function(){});
 }catch(error){
  set(status,"提交结果暂未确认，正在只读核对存档…");
  try{
   var args={world_id:state.attempt.world_id,mutation_id:state.attempt.advance_id,kind:"advance"};
   var checked=await callWidgetTool("inspect_commit_status",args,bridge);
   var receipt=checked&&!checked.isError&&checked.structuredContent;
   if(receipt&&["committed_current","recorded_elsewhere","world_missing"].includes(receipt.status)){
    state.complete=true;state.busy=false;commit.disabled=true;status.className=receipt.status==="committed_current"?"success":"error";
    set(status,receipt.status==="committed_current"?"已查到本轮存档，无需再次推进。":receipt.message);set(commit,receipt.status==="committed_current"?"已查到存档":"旧卡已停用");return;
   }
  }catch(_){}
  state.busy=false;status.className="error";set(status,error&&error.message||"保存失败；请重试同一张卡");set(commit,"重试相同内容");commit.disabled=false}
});
bridge("ui/initialize",{appInfo:{name:"Worldbook幕后审核卡",version:"${APP_VERSION}"},appCapabilities:{},protocolVersion:"2026-01-26"})
 .then(function(){window.parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized"},"*")})
 .catch(function(){});
})();</script></body></html>`;
