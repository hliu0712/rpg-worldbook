import { checkConditions, type ReadConditions } from "./context-triggers";
import type { StateEvent, World } from "./worldbook";

export type ChapterProposal = {
  title: string; conflict: string; pacing: string; foreshadowing: string[];
  agenda_ids: string[]; thread_refs: string[]; read_conditions?: ReadConditions;
  reason: string; evidence: string; expected_version?: number; start_new_chapter?: boolean;
};
export type ChapterGuidance = ChapterProposal & {
  id: string; revisionId: string; previousRevisionId: string | null; version: number;
  sourceSessionId: string; sourceBranchId: string; createdAt: string;
};
export function copyChapter(chapter: ChapterGuidance | undefined): ChapterGuidance | undefined {
  return chapter ? { ...chapter, foreshadowing:[...chapter.foreshadowing], agenda_ids:[...chapter.agenda_ids], thread_refs:[...chapter.thread_refs], read_conditions:chapter.read_conditions ? Object.fromEntries(Object.entries(chapter.read_conditions).map(([kind, values])=>[kind, values.map((value)=>({...value}))])) : undefined } : undefined;
}
export function validateChapterProposal(world: World, proposal: ChapterProposal, threads: string[]) {
  if (proposal.expected_version !== (world.chapterGuidance?.version ?? 0)) throw new Error("章节框架版本已变化，请重新读取并审核；不能用旧设计覆盖当前章节。");
  if (!proposal.reason.trim() || !proposal.evidence.trim()) throw new Error("章节设计需注明变更原因与用户给出的设计依据。");
  for (const id of proposal.agenda_ids) if (!(world.agendas ?? []).some((agenda)=>agenda.id===id)) throw new Error("章节引用了不存在的幕后计划，请先读取已有计划。");
  for (const text of proposal.thread_refs) if (!threads.includes(text)) throw new Error("章节引用了未登记线索，请先核对本次审核的线索清单。");
  for (const condition of Object.values(proposal.read_conditions ?? {}).flat()) {
    if (["entity","present","state"].includes(condition.kind) && !world.entries.some((entry)=>entry.id===condition.value)) throw new Error("章节触发条件中的实体不存在。");
    if (condition.kind === "state" && (!condition.field || condition.equals === undefined)) throw new Error("章节状态条件需字段和精确值。");
  }
}
export function chapterBrief(world: World, scene: string, activeIds: Set<string>, states: StateEvent[]) {
  const chapter=world.chapterGuidance;
  if (!chapter || !checkConditions(chapter.read_conditions,world,scene,activeIds,states).matched) return "";
  const short=(value:string,max:number)=>value.length>max?`${value.slice(0,max)}…（设计摘录）`:value;
  const agendas=(world.agendas ?? []).filter((agenda)=>chapter.agenda_ids.includes(agenda.id));
  return ["## GM CHAPTER_GUIDANCE（设计与计划，不是已发生事实；不决定玩家行动，不保证结果）",
    `${chapter.title}｜框架版本 ${chapter.version}｜来源 ${chapter.sourceSessionId}`,
    `核心冲突：${short(chapter.conflict,400)}`,`节奏提示：${short(chapter.pacing,160)}`,
    ...agendas.slice(0,3).map((agenda)=>`NPC 目标引用 ${agenda.id}：${agenda.actor} 希望 ${short(agenda.objective,140)}（${agenda.status}；尝试不等于成功）`),
    ...chapter.foreshadowing.slice(0,3).map((hint)=>`伏笔候选，尚未发生：${short(hint,140)}`),
    chapter.thread_refs.length?`已登记线索引用：${chapter.thread_refs.slice(0,3).map((text)=>short(text,100)).join("；")}`:"",
    `完整设计及原因：fetch chapter:${world.id}:current；框架不随每轮行动自行改写。已发生情况仍以 HEAD/状态账本为准，NPC 知情仍需角色知识核对，设计不授权秘密。`,
  ].filter(Boolean).join("\n");
}
