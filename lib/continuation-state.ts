export type ContinuationState = {
  phase?: string; awaiting?: string; pending_choice?: string;
  next_beat?: string; discussed_only?: string[];
};
export const continuationValues = (value: ContinuationState) => [value.phase, value.awaiting, value.pending_choice, value.next_beat, ...(value.discussed_only ?? [])].filter((text): text is string => !!text);
export function checkContinuation(value: ContinuationState, source: string) {
  const norm = (text: string) => text.normalize("NFKC").replace(/\s+/g, "");
  if (continuationValues(value).some((text) => !norm(source).includes(norm(text)))) throw new Error("接续状态必须摘录本批原文；计划与讨论不能写成已发生事实");
  return structuredClone(value);
}
