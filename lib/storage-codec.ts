const PREFIX = "gz1:";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function encodeStoredJson(json: string): Promise<string> {
  const source = new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
  const compressed = new Uint8Array(await new Response(source).arrayBuffer());
  return `${PREFIX}${bytesToBase64(compressed)}`;
}

export async function decodeStoredJson(value: string): Promise<string> {
  if (!value.startsWith(PREFIX)) return value;
  const bytes = base64ToBytes(value.slice(PREFIX.length));
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const source = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(source).text();
}

export function storedJsonIsCompressed(value: string): boolean {
  return value.startsWith(PREFIX);
}

// Plain JSON records only. Emit bounded pieces instead of materialising an
// entire world (including every historical checkpoint) as another large string.
function* jsonTokens(value: unknown, ancestors = new Set<object>()): Generator<string> {
  if (value === null || typeof value !== "object") {
    const text = JSON.stringify(value);
    if (text === undefined) throw new Error("记录中包含不可序列化的值");
    yield text;
    return;
  }
  if (ancestors.has(value)) throw new Error("记录中存在循环引用");
  ancestors.add(value);
  if (Array.isArray(value)) {
    yield "[";
    for (let i = 0; i < value.length; i++) {
      if (i) yield ",";
      const item = value[i];
      yield* jsonTokens(item === undefined || typeof item === "function" || typeof item === "symbol" ? null : item, ancestors);
    }
    yield "]";
  } else {
    yield "{";
    let first = true;
    for (const key of Object.keys(value)) {
      const item = (value as Record<string, unknown>)[key];
      if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
      if (!first) yield ",";
      first = false;
      yield JSON.stringify(key); yield ":"; yield* jsonTokens(item, ancestors);
    }
    yield "}";
  }
  ancestors.delete(value);
}

const JSON_CHUNK = 32_768;
function* textChunks(tokens: Iterable<string>): Generator<string> {
  let pending = "";
  for (const token of tokens) {
    pending += token;
    while (pending.length >= JSON_CHUNK) {
      // Never split a surrogate pair before UTF-8 encoding.
      const last = pending.charCodeAt(JSON_CHUNK - 1);
      const end = last >= 0xd800 && last <= 0xdbff ? JSON_CHUNK - 1 : JSON_CHUNK;
      yield pending.slice(0, end);
      pending = pending.slice(end);
    }
  }
  if (pending) yield pending;
}

export async function storageDigest(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

// Hash fixed text chunks, then their ordered hashes: bounded memory, stable
// across stream pull boundaries. This is an internal equality fingerprint.
export async function storedJsonFingerprint(text: string): Promise<string> {
  const hashes: string[] = [];
  for (const chunk of textChunks([text])) hashes.push(await storageDigest(chunk));
  return storageDigest(hashes.join(""));
}

export async function encodeStoredValue(value: unknown): Promise<{ payload: string; fingerprint: string }> {
  const chunks = textChunks(jsonTokens(value));
  const hashes: string[] = [];
  const encoder = new TextEncoder();
  const source = new ReadableStream<BufferSource>({
    async pull(controller) {
      try {
        const next = chunks.next();
        if (next.done) { controller.close(); return; }
        const bytes = encoder.encode(next.value);
        hashes.push(await storageDigest(bytes));
        controller.enqueue(bytes);
      } catch (error) { controller.error(error); }
    },
  });
  const compressed = new Uint8Array(await new Response(source.pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
  return { payload: `${PREFIX}${bytesToBase64(compressed)}`, fingerprint: await storageDigest(hashes.join("")) };
}
