import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: [new URL("../lib/locale.ts", import.meta.url).pathname],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const { initialLocale } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

test("uses the browser language until the reader selects a preferred language", () => {
  assert.equal(initialLocale(undefined, "fr-CA;q=0.9, en-US;q=0.8, zh-CN;q=0.5"), "en");
  assert.equal(initialLocale(undefined, "en;q=0.1, zh-Hant;q=0.8"), "zh");
  assert.equal(initialLocale(undefined, "zh;q=0, es;q=1"), "en");
  assert.equal(initialLocale(undefined, null), "zh");
  assert.equal(initialLocale("zh", "en-US"), "zh");
  assert.equal(initialLocale("en", "zh-CN"), "en");
  assert.equal(initialLocale("unsupported", "zh-CN"), "zh");
});
