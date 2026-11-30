import type { World } from "./worldbook";

export function normalizeEntityRef(world: World, input: string): string {
  let value = input.trim();
  if (/^https?:\/\//i.test(value)) {
    try { value = decodeURIComponent(new URL(value).hash.slice(1)); }
    catch { throw new Error("实体链接格式无效"); }
  }
  if (value.startsWith("entry:")) {
    const [, worldId, ...rest] = value.split(":");
    if (worldId !== world.id || rest.length !== 1) throw new Error("实体引用不属于当前世界");
    value = rest[0];
  }
  if (!world.entries.some((entry) => entry.id === value)) throw new Error(`找不到实体：${input}`);
  return value;
}
