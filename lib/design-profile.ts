import { activeCheckpoint, currentState, ensureWorldBranches, updateWorkingCheckpoint, type LibraryData, type WorldEntry } from "./worldbook";
import { normalizeEntityRef } from "./entity-ref";

export type DesignField = {
    field: string;
    value: string;
    status: "confirmed" | "pending";
    evidence: string;
    sourceSessionId: string;
};
export type DesignInput = {
    world_id: string;
    mutation_id: string;
    raw_text: string;
    title: string;
    target_id?: string;
    type: "角色" | "地点" | "势力" | "物品" | "其他";
    protagonist?: boolean;
    visibility?: "public" | "gm_only";
    fields: {
        field: string;
        value: string;
        status: "confirmed" | "pending";
        evidence: string;
    }[];
};
const normalized = (text: string) => text.normalize("NFKC").replace(/\s+/g, "");
export function designValueSupported(value: string, evidence: string) {
    if (/^[+-]?\d+(?:\.\d+)?$/.test(value)) {
        return [...evidence.normalize("NFKC").matchAll(/[+\-−]?\d+(?:\.\d+)?/g)].some(match => match[0] === value);
    }
    return value.length > 0 && normalized(evidence).includes(normalized(value));
}
export function applyDesignProfile(library: LibraryData, input: DesignInput, digest: string): {
    library: LibraryData;
    result: Record<string, unknown>;
} {
    const original = library.worlds.find(world => world.id === input.world_id);
    if (!original)
        throw new Error("找不到目标世界");
    const world = ensureWorldBranches(original, library.sessions);
    let existing: WorldEntry | undefined;
    if (input.target_id) {
        try {
            const id = normalizeEntityRef(world, input.target_id);
            existing = world.entries.find(entry => entry.id === id);
        } catch { /* Invalid references receive the field diagnostic below. */ }
    }
    const nameKey = (name: string) => normalized(name).toLowerCase();
    const matchesTitle = (entry: WorldEntry) => [entry.title, ...(entry.aliases ?? [])].some(name => nameKey(name) === nameKey(input.title));
    const issues: {
        code: string;
        path: string;
        message: string;
    }[] = [];
    const reject = (code: string, path: string, message: string) => issues.push({ code, path, message });
    if (input.target_id && (!existing || existing.type !== input.type))
        reject("DESIGN_TARGET_INVALID", "target_id", "请使用本世界同类型实体的真实ID");
    if (existing && !matchesTitle(existing))
        reject("DESIGN_TARGET_NAME_MISMATCH", "title", "标题与目标人物或条目的登记名称、别名不符，请核对目标ID");
    if (!existing && world.entries.some(matchesTitle))
        reject("DESIGN_TARGET_REQUIRED", "target_id", "已有同名条目，请核对真实实体ID");
    if (!existing && !normalized(input.raw_text).includes(normalized(input.title)))
        reject("DESIGN_NAME_SOURCE", "title", "新增实体名称需要原文依据");
    if (existing && input.visibility && input.visibility !== (existing.visibility ?? "public"))
        reject("DESIGN_VISIBILITY_REVIEW", "visibility", "知情边界变更需要单独核对");
    if (input.protagonist && (input.type !== "角色" || world.protagonistId && world.protagonistId !== existing?.id))
        reject("DESIGN_PROTAGONIST_REVIEW", "protagonist", "请核对当前主角及目标人物");
    const fields = new Map((existing?.designFields ?? []).map(field => [normalized(field.field), field]));
    const seen = new Set<string>();
    const states = currentState(world);
    input.fields.forEach((field, index) => {
        const path = `fields[${index}]`;
        if (seen.has(normalized(field.field)))
            reject("DESIGN_DUPLICATE_FIELD", path, "同批字段重复，请合并后提交");
        seen.add(normalized(field.field));
        if (field.evidence.trim().length < 2 || !input.raw_text.includes(field.evidence))
            reject("DESIGN_EVIDENCE_MISMATCH", path + ".evidence", "证据必须为此次原文摘录");
        if ((field.status === "confirmed" || field.value) && !designValueSupported(field.value, field.evidence))
            reject("DESIGN_VALUE_MISMATCH", path + ".value", "字段值需能在该证据中定位；待定项可留空值");
        if (field.status === "confirmed" && /待定|未定|待确认|暂定|尚未确定|以后再定/.test(field.evidence))
            reject("DESIGN_PENDING_REVIEW", path + ".status", "待定设计需要保留pending状态或提供明确确认依据");
        const previous = fields.get(normalized(field.field));
        if (previous?.status === "confirmed" && (field.status !== "confirmed" || normalized(previous.value) !== normalized(field.value)))
            reject("DESIGN_CORRECTION_REVIEW", path, "已有确认值的修改需要单独核对");
        const state = states.find(state => (existing ? state.subjectId === existing.id || state.subject === existing.title : state.subject === input.title) && normalized(state.field) === normalized(field.field));
        if (state && (field.status !== "confirmed" || normalized(state.to) !== normalized(field.value)))
            reject("DESIGN_STATE_CONFLICT", path, "当前状态已有值，请核对后通过剧情状态流程修改");
        fields.set(normalized(field.field), { ...field, sourceSessionId: `session-${input.mutation_id}` });
    });
    if (issues.length)
        return { library, result: { status: "needs_review", written: false, issues } };
    const now = new Date().toISOString();
    const confirmed = input.fields.filter(field => field.status === "confirmed");
    const content = confirmed.map(field => `【初始设定】${field.field}：${field.value}\n原文证据：${field.evidence}`).join("\n");
    const entry: WorldEntry = existing ? { ...existing, designFields: [...fields.values()], content: [existing.content, content].filter(Boolean).join("\n"), updatedAt: now }
        : { id: crypto.randomUUID(), type: input.type, title: input.title, subtitle: "初始资料", content, designFields: [...fields.values()], tags: [], triggers: [input.title], priority: 80, mode: "keyword", pinned: false, tier: "high", visibility: input.visibility ?? "public", sourceEvidence: input.raw_text, createdAt: now, updatedAt: now };
    // Replacing an entry preserves its original provenance. The new session
    // records exactly which fields this request supplied.
    let next = updateWorkingCheckpoint({ ...world, entries: existing ? world.entries.map(item => item.id === existing.id ? entry : item) : [...world.entries, entry], ...(input.protagonist ? { protagonistId: entry.id } : {}) });
    const head = activeCheckpoint(next)!;
    const sessionId = `session-${input.mutation_id}`;
    next = { ...next, branches: next.branches!.map(branch => branch.id !== next.activeBranchId ? branch : { ...branch, checkpoints: branch.checkpoints.map(point => point.id !== head.id ? point : { ...point, sessionId, sessionIds: [...point.sessionIds, sessionId] }) }) };
    const session = { id: sessionId, worldId: world.id, title: `[设定建档] ${input.title}`, sourceName: "用户授权设定原文", rawText: input.raw_text, summary: `设定建档，${confirmed.length} 项已确认、${input.fields.length - confirmed.length} 项待定。`, currentScene: head.currentScene, openThreads: head.openThreads, changeCount: 1, branchId: next.activeBranchId, recordKind: "design" as const, automaticRequestDigest: digest, createdAt: now };
    return { library: { ...library, worlds: library.worlds.map(item => item.id === world.id ? next : item), sessions: [session, ...library.sessions] }, result: { status: "saved", written: true, entry_id: entry.id, checkpoint_id: head.id, pending_count: [...fields.values()].filter(field => field.status === "pending").length } };
}
