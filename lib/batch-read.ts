import type { LibraryData } from "./worldbook";
import { fetchSnapshotItem, type ReadExpectation } from "./read-snapshot";

export async function fetchMany(library: LibraryData, requests: ({ id: string; offset_chars?: number } & ReadExpectation)[], baseUrl: string, maxChars = 4000, totalChars = 24000) {
  let remaining = totalChars;
  const cache = new Map<string, Promise<string>>();
  const results = [];
  for (const request of requests) {
    const { id, offset_chars = 0 } = request;
    if (remaining === 0) { results.push({ id, status: "deferred", next_offset: offset_chars, next_call: { tool: "fetch", arguments: { ...request, max_chars: maxChars } } }); continue; }
    const result = await fetchSnapshotItem(library, request, baseUrl, Math.min(maxChars, remaining), cache);
    if (result.status === "ok") remaining -= result.item.text.length;
    results.push(result);
  }
  return { audience: "gm", results, returned_chars: totalChars - remaining, total_char_limit: totalChars, note: "正文可能含暗档；只复用当前世界线的事实。使用 item.next_call 携带存档点续读；snapshot_changed 时重新接档；deferred 项未读取。" };
}
