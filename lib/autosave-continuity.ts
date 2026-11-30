// Only interpret a date that introduces the current scene. A match date
// mentioned later in prose may be historical or a future appointment.
function sceneDate(scene: string | undefined) {
  const match = scene?.trim().match(/^(?:当前(?:剧情|场景|时间)?[：:\s]*)?(\d{4})[-年](\d{1,2})[-月](\d{1,2})(?!\d)/);
  if (!match) return;
  const [,year,month,day] = match.map(Number);
  const instant = new Date(Date.UTC(year, month - 1, day));
  if (instant.getUTCFullYear() !== year || instant.getUTCMonth() !== month - 1 || instant.getUTCDate() !== day) return;
  return instant;
}

export type ContinuityInput = { played_date?: string; previous_turn_unstaged?: boolean; use_saved_scene?: boolean };
type DraftHint = { id: string; branch: string | null; scene: string | null; base: string | null };
export function continuityCheck(mode: string, headScene: string, branch: string | null, ancestry: Set<string>, drafts: DraftHint[], input?: ContinuityInput) {
  if (mode !== "smart" || input?.use_saved_scene) return;
  const head = sceneDate(headScene);
  const later = (date?: Date) => head && date && (date.getTime() - head.getTime()) / 86400000 >= 30;
  const draft = drafts.find(item => item.branch === branch && item.base && ancestry.has(item.base) && later(sceneDate(item.scene ?? "")));
  const played = sceneDate(input?.played_date);
  if (!draft && !later(played) && !input?.previous_turn_unstaged) return;
  return {
    status: "possible_save_gap", saved_date: head?.toISOString().slice(0,10), played_date: input?.played_date,
    draft_id: draft?.id, draft_date: draft ? sceneDate(draft.scene!)?.toISOString().slice(0,10) : undefined,
    previous_turn_unstaged: !!input?.previous_turn_unstaged,
    instruction: `先核对剧情进度，再续写。云端场景 ${head?.toISOString().slice(0,10) ?? "日期未标明"}。${draft ? "待核对草稿 " + draft.id + "，场景日期 " + sceneDate(draft.scene!)!.toISOString().slice(0,10) + "。" : ""}${played ? "对话已演到 " + input?.played_date + "。" : ""}草稿与对话日期仅作线索。有本分支尚未暂存的近期原文，沿用原turn_id调用stage_story_turn；跨期缺档按事件对照原GM回复及已存历史，从最早缺口逐段补录。缺原文先向玩家说明。玩家明确选择从云端场景继续时传continuity.use_saved_scene=true。`,
  };
}
