import type { Checkpoint, World, WorldClock } from "./worldbook";

export type ThreadNote = {
  text: string; tags: string[]; related_entity_ids: string[];
  visibility: "public" | "gm_only"; known_by: string[]; evidence: string;
  due_tick?: number; due_unit?: WorldClock["unit"];
};

export function mergeThreadNotes(head: Checkpoint, texts: string[], notes: ThreadNote[] = [], world: World, base?: Checkpoint): ThreadNote[] {
  const map = new Map((head.threadNotes ?? []).filter((note) => texts.includes(note.text)).map((note) => [note.text, note]));
  const seen = new Set<string>();
  for (const note of notes) {
    if (seen.has(note.text)) throw new Error("同一条线索不能重复标注");
    seen.add(note.text);
    if (!texts.includes(note.text)) throw new Error("线索标注必须对应当前未完线索，请把新增线索同时写入 open_threads");
    if (note.related_entity_ids.some((id) => !world.entries.some((entry) => entry.id === id))) throw new Error("线索关联实体不存在，请使用当前世界的实体 ID");
    if ((note.due_tick === undefined) !== (note.due_unit === undefined)) throw new Error("线索期限需要同时提供世界时间刻度和单位");
    if (base && JSON.stringify(base.threadNotes?.find((item) => item.text === note.text)) !== JSON.stringify(head.threadNotes?.find((item) => item.text === note.text))) throw new Error("这条线索在审核期间已被修改，请重新审核其标注");
    map.set(note.text, { ...note, tags: [...note.tags], related_entity_ids: [...note.related_entity_ids], known_by: [...note.known_by] });
  }
  return [...map.values()];
}

export function threadReminders(world: World, head: Checkpoint, action: string) {
  const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase();
  const context = normalize(`${head.currentScene} ${action}`);
  const notes = new Map((head.threadNotes ?? []).map((item) => [item.text, item]));
  const clock = head.clock ?? world.clock;
  const rows = head.openThreads.map((text) => {
    const note = notes.get(text);
    const related = world.entries.filter((entry) => note?.related_entity_ids.includes(entry.id) || [entry.title, ...(entry.aliases ?? [])].some((name) => name.length >= 2 && normalize(text).includes(normalize(name))));
    const keywords = [...(note?.tags ?? []), ...related.flatMap((entry) => [entry.title, ...(entry.aliases ?? [])])];
    const matched = keywords.filter((term) => term.length >= 2 && context.includes(normalize(term)));
    const due = note?.due_tick !== undefined && note.due_unit === clock?.unit && !!clock && clock.tick >= note.due_tick;
    return { text, visibility: note?.visibility ?? "public", known_by: note?.known_by ?? [], evidence: note?.evidence ?? null,
      related_entity_ids: related.map((entry) => entry.id), matched_keywords: [...new Set(matched)],
      due_tick: note?.due_tick ?? null, due_unit: note?.due_unit ?? null,
      deadline_status: due ? "due_or_overdue" : note?.due_tick === undefined ? "unspecified" : note.due_unit === clock?.unit ? "upcoming" : "unit_mismatch",
      reason: due ? "已到记录的世界内期限；只提醒，不自动判定结果" : matched.length ? "当前人物或场景命中" : "尚未解决的线索",
      score: due ? 2 : matched.length ? 1 : 0 };
  });
  const sorted = rows.sort((a, b) => b.score - a.score);
  return { items: sorted.slice(0, 8).map(({ score, ...row }) => row), total_open: rows.length, omitted_count: Math.max(0, rows.length - 8), note: "只根据已存线索与关键词提醒；期限使用世界内刻度，不能推断现实日期或自动安排结果。" };
}
