export type SceneContinuity = { world_id: string; branch_id: string; checkpoint_id: string; read_version: string; entry_ids: string[]; scope_terms?: string[] };
const shortReply = /^(?:m|继续|接着|然后呢|嗯|嗯嗯|点头|好|好的|…|\.{1,3})[！!。？?\s]*$/i;
export function continuityEntries(cursor: SceneContinuity | undefined, current: Omit<SceneContinuity, "entry_ids">, action: string) {
  if (!cursor) return { entryIds: [] as string[], scopes: [] as string[], status: "rebuilt_from_head" };
  const valid = cursor.world_id === current.world_id && cursor.branch_id === current.branch_id && cursor.checkpoint_id === current.checkpoint_id && cursor.read_version === current.read_version;
  if (!valid) return { entryIds: [] as string[], scopes: [] as string[], status: "stale_rebuilt_from_head" };
  const carry = !action.trim() || shortReply.test(action.trim());
  return { entryIds: carry ? [...new Set(cursor.entry_ids)].slice(0, 16) : [], scopes: carry ? [...new Set(cursor.scope_terms ?? [])].slice(0, 12) : [], status: carry ? "continued_same_snapshot" : "new_action" };
}
