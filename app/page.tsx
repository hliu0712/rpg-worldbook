"use client";

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import {
  DEFAULT_LIBRARY,
  ENTRY_TYPES,
  activeCheckpoint,
  createStoryBranch,
  currentState,
  ensureWorldBranches,
  makeId,
  mergeLibraries,
  normalizeLibrary,
  rewindStoryBranch,
  switchStoryBranch,
  updateWorkingCheckpoint,
  type EntryType,
  type LibraryData,
  type World,
  type WorldEntry,
} from "../lib/worldbook";
import { assembleGenerationPrompt } from "../lib/generation-prompt";
import { compileTurnPack, entryTier } from "../lib/turn-engine";
import { checkWorldHealth } from "../lib/memory-integrity";
import { createOffscreenAgenda, offscreenFollowup } from "../lib/offscreen";
import { renameWorldEntity } from "../lib/canonical";
import { buildChapterRecap, compareWorldBranches } from "../lib/recap";
import { BRAND_NAME, BRAND_NICKNAME } from "../lib/brand";
import StoragePanel from "./StoragePanel";
import { APP_RELEASE } from "../lib/version";

const STORAGE_KEY = "narraverse-rpg-worldbook-v1";
type View = "inbox" | "memory" | "ledger" | "sessions" | "continue" | "offscreen" | "recap" | "local";
type SyncStatus = "loading" | "ready" | "saving" | "offline" | "conflict";
function NavIcon({ name }: { name: View | "branch" | "lock" }) {
  const paths = {
    inbox: "M12 3v11m-4-4 4 4 4-4M5 8H3v12h18V8h-2",
    memory: "M12 5v16M12 5C9 3 6 3 3 4v15c3-1 6-1 9 2 3-3 6-3 9-2V4c-3-1-6-1-9 1Z",
    ledger: "M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4M10 16v4",
    sessions: "M7 3h10l4 4v14H7V3Zm10 0v5h4M3 7v14M11 12h6m-6 4h6",
    continue: "m9 5 11 7-11 7V5ZM4 5v14",
    offscreen: "M3 18h18M5 14l5-5 4 3 5-7M18 5h1v1",
    recap: "M4 4h16v16H4zM8 8h8m-8 4h8m-8 4h5",
    local: "M7 17H6a4 4 0 0 1-1-8 7 7 0 0 1 13-2 5 5 0 0 1 0 10h-1m-5 4V11m-3 3 3-3 3 3",
    branch: "M6 3v12a4 4 0 0 0 8 0V9m0 0-3 3m3-3 3 3M3 5h6",
    lock: "M6 10h12v11H6V10Zm3 0V6a3 3 0 0 1 6 0v4m-3 4v3",
  };
  return <svg className="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
type CloudLibraryResponse = { library: LibraryData | null; revision: number; updatedAt: string | null; error?: string };

function changedRecords<T extends { id: string }>(current: T[], previous: T[]): T[] {
  const before = new Map(previous.map((item) => [item.id, JSON.stringify(item)]));
  return current.filter((item) => JSON.stringify(item) !== before.get(item.id));
}

const TYPE_META: Record<EntryType, { glyph: string; color: string }> = {
  角色: { glyph: "人", color: "clay" }, 地点: { glyph: "地", color: "moss" }, 势力: { glyph: "势", color: "violet" },
  物品: { glyph: "物", color: "gold" }, 规则: { glyph: "律", color: "red" }, 事件: { glyph: "史", color: "blue" },
  任务: { glyph: "任", color: "amber" }, 其他: { glyph: "记", color: "stone" },
};

function estimateTokens(text: string) {
  const zh = (text.match(/[\u3400-\u9fff]/g) ?? []).length;
  return Math.max(1, Math.ceil(zh * 1.1 + (text.length - zh) / 4));
}
function displayDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Pacific/Auckland",
  }).format(new Date(value));
}
function downloadText(filename: string, text: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = filename; anchor.click(); URL.revokeObjectURL(url);
}
export default function Home() {
  const [library, setLibrary] = useState<LibraryData>(DEFAULT_LIBRARY);
  const [hydrated, setHydrated] = useState(false);
  const [view, setView] = useState<View>("inbox");
  const [editingMemory, setEditingMemory] = useState(false);
  const [category, setCategory] = useState<"全部" | EntryType>("全部");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState("entry-mistport");
  const [selectedSessionId, setSelectedSessionId] = useState("session-12");
  const [importText, setImportText] = useState("");
  const [sourceName, setSourceName] = useState("粘贴的剧情文本");
  const [turnAction, setTurnAction] = useState("");
  const [turnBudget, setTurnBudget] = useState(16000);
  const [turnView, setTurnView] = useState<"gm" | "player">("gm");
  const [newBranchName, setNewBranchName] = useState("");
  const [agendaActor, setAgendaActor] = useState("");
  const [agendaObjective, setAgendaObjective] = useState("");
  const [agendaResources, setAgendaResources] = useState("");
  const [agendaObstacles, setAgendaObstacles] = useState("");
  const [advanceTicks, setAdvanceTicks] = useState(1);
  const [advanceUnit, setAdvanceUnit] = useState<"scene" | "day" | "week" | "month">("day");
  const [advanceLabel, setAdvanceLabel] = useState("");
  const [compareLeftId, setCompareLeftId] = useState("");
  const [compareRightId, setCompareRightId] = useState("");
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("loading");
  const [syncAttempt, setSyncAttempt] = useState(0);
  const [worldPanel, setWorldPanel] = useState(false);
  const [newWorldName, setNewWorldName] = useState("");
  const [toast, setToast] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const backupRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef(library);
  const revisionRef = useRef(0);
  const lastSyncedRef = useRef("");
  const saveTimerRef = useRef<number | null>(null);
  const deleteBusyRef = useRef(false);
  const saveInFlightRef = useRef(false);
  const pendingSaveRef = useRef<{ snapshot: string; base: string; body: string; method: "PATCH" | "PUT" } | null>(null);
  const replaceBackupRef = useRef(false);
  const retryTimerRef = useRef<number | null>(null);

  const world = library.worlds.find((item) => item.id === library.activeWorldId) ?? library.worlds[0];
  const entries = world.entries;
  const selected = entries.find((entry) => entry.id === selectedId);
  const checkpoint = activeCheckpoint(world);
  useEffect(() => setEditingMemory(false), [selectedId, world.id]);
  const visibleSessionIds = checkpoint ? new Set(checkpoint.sessionIds) : null;
  const worldSessions = library.sessions.filter((session) => session.worldId === world.id && (!visibleSessionIds || visibleSessionIds.has(session.id))).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const states = currentState(world);
  const branch = world.branches?.find((item) => item.id === world.activeBranchId);
  const recap = useMemo(() => view === "recap" ? buildChapterRecap(library, world.id) : null, [view, library, world.id]);
  const branches = world.branches ?? [];
  const leftBranchId = branches.some((item) => item.id === compareLeftId) ? compareLeftId : (world.activeBranchId ?? branches[0]?.id ?? "");
  const rightBranchId = branches.some((item) => item.id === compareRightId) ? compareRightId : (branches.find((item) => item.id !== leftBranchId)?.id ?? "");
  const comparison = useMemo(() => view === "recap" && leftBranchId && rightBranchId && leftBranchId !== rightBranchId ? compareWorldBranches(world, leftBranchId, rightBranchId) : null, [view, world, leftBranchId, rightBranchId]);
  const health = useMemo(() => view === "local" ? checkWorldHealth(world) : null, [view, world]);
  const selectedSession = library.sessions.find((session) => session.worldId === world.id && session.id === selectedSessionId) ?? worldSessions[0];
  const recordSessions = selectedSession && !worldSessions.some((session) => session.id === selectedSession.id) ? [selectedSession, ...worldSessions] : worldSessions;

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    void (async () => {
      let localLibrary = DEFAULT_LIBRARY;
      let hasLocalLibrary = false;
      try {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (stored) {
          const normalized = normalizeLibrary(JSON.parse(stored));
          if (normalized) { localLibrary = normalized; hasLocalLibrary = true; }
        }
      } catch { setToast("本地缓存读取失败，将从本地恢复"); }

      try {
        const response = await fetch("/api/library", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("本地暂时不可用");
        const cloud = await response.json() as CloudLibraryResponse;
        if (cancelled) return;
        if (cloud.library) {
          revisionRef.current = cloud.revision;
          lastSyncedRef.current = JSON.stringify(cloud.library);
          setLibrary(hasLocalLibrary ? mergeLibraries(localLibrary, cloud.library) : cloud.library);
          setSyncStatus("ready");
        } else {
          const createResponse = await fetch("/api/library", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ library: localLibrary, expected_revision: 0 }),
            signal: controller.signal,
          });
          if (!createResponse.ok) throw new Error("无法建立本地存档");
          const created = await createResponse.json() as CloudLibraryResponse;
          revisionRef.current = created.revision;
          lastSyncedRef.current = JSON.stringify(created.library ?? localLibrary);
          setLibrary(created.library ?? localLibrary);
          setSyncStatus("ready");
        }
      } catch (error) {
        if (cancelled || controller.signal.aborted) return;
        setLibrary(localLibrary);
        setSyncStatus("offline");
        setToast(error instanceof Error ? `${error.message}，已保留本地缓存` : "本地暂时不可用，已保留本地缓存");
      } finally {
        if (!cancelled) setHydrated(true);
      }
    })();
    return () => { cancelled = true; controller.abort(); };
  }, []);

  useEffect(() => {
    libraryRef.current = library;
  }, [library]);

  useEffect(() => {
    if (!hydrated) return;
    const serialized = JSON.stringify(library);
    try { localStorage.setItem(STORAGE_KEY, serialized); }
    catch { window.setTimeout(() => setToast("浏览器缓存空间不足，请导出 JSON 备份"), 0); }
    if (serialized === lastSyncedRef.current) return;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    setSyncStatus("saving");
    saveTimerRef.current = window.setTimeout(() => {
      void (async () => {
        if (saveInFlightRef.current || deleteBusyRef.current) return;
        saveInFlightRef.current = true;
        let retryable = true;
        try {
          const snapshot = JSON.stringify(libraryRef.current);
          const base = lastSyncedRef.current;
          const previous = base ? normalizeLibrary(JSON.parse(base)) : null;
          if (!previous) throw new Error("无法确认本地基准，请刷新后重试");
          let pending = pendingSaveRef.current;
          if (!pending || pending.snapshot !== snapshot || pending.base !== base) {
            const current = libraryRef.current;
            const method = replaceBackupRef.current ? "PUT" : "PATCH";
            const body = method === "PUT"
              ? JSON.stringify({ library: current, expected_revision: revisionRef.current })
              : JSON.stringify({
                  mutation_id: makeId("edit"), expected_revision: revisionRef.current,
                  worlds: changedRecords(current.worlds, previous.worlds),
                  sessions: changedRecords(current.sessions, previous.sessions),
                  ...(current.activeWorldId !== previous.activeWorldId ? { active_world_id: current.activeWorldId } : {}),
                });
            pending = { snapshot, base, body, method };
            pendingSaveRef.current = pending;
          }
          const response = await fetch("/api/library", {
            method: pending.method,
            headers: { "Content-Type": "application/json", ...(pending.method === "PATCH" ? { Prefer: "return=minimal" } : {}) },
            body: pending.body,
          });
          if (response.status === 409) {
            pendingSaveRef.current = null;
            setSyncStatus("conflict");
            const latestResponse = await fetch("/api/library", { cache: "no-store" });
            if (!latestResponse.ok) throw new Error("无法重新读取本地版本");
            const latest = await latestResponse.json() as CloudLibraryResponse;
            if (!latest.library) throw new Error("本地版本为空");
            const merged = mergeLibraries(libraryRef.current, latest.library);
            revisionRef.current = latest.revision;
            lastSyncedRef.current = JSON.stringify(latest.library);
            setLibrary(merged);
            setToast("检测到另一端的新变化，已合并后继续同步");
            setSyncAttempt((value) => value + 1);
            return;
          }
          if (!response.ok) {
            retryable = response.status >= 500 || response.status === 408 || response.status === 429;
            const failure = await response.json().catch(() => ({})) as { error?: string };
            throw new Error(failure.error || "本地保存失败");
          }
          const saved = await response.json() as CloudLibraryResponse;
          if (!saved.library && pending.method !== "PATCH") throw new Error("服务端未确认保存内容");
          revisionRef.current = saved.revision;
          lastSyncedRef.current = saved.library ? JSON.stringify(saved.library) : pending.snapshot;
          pendingSaveRef.current = null;
          replaceBackupRef.current = false;
          if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
          const stillPending = JSON.stringify(libraryRef.current) !== lastSyncedRef.current;
          setSyncStatus(stillPending ? "saving" : "ready");
          if (stillPending) setSyncAttempt((value) => value + 1);
        } catch (error) {
          setSyncStatus("offline");
          setToast(error instanceof Error ? `${error.message}，修改仍保留在本地缓存` : "本地保存失败，修改仍保留在本地缓存");
          if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
          if (retryable) retryTimerRef.current = window.setTimeout(() => setSyncAttempt((value) => value + 1), 15_000);
        } finally {
          saveInFlightRef.current = false;
        }
      })();
    }, 650);
    return () => { if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current); };
  }, [hydrated, library, syncAttempt]);

  useEffect(() => {
    const retry = () => setSyncAttempt((value) => value + 1);
    window.addEventListener("online", retry);
    return () => { window.removeEventListener("online", retry); if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current); };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    const refresh = () => {
      if (document.visibilityState === "hidden" || JSON.stringify(libraryRef.current) !== lastSyncedRef.current) return;
      void fetch("/api/library", { cache: "no-store" }).then(async (response) => {
        if (!response.ok) return;
        const latest = await response.json() as CloudLibraryResponse;
        if (latest.library && latest.revision > revisionRef.current) {
          revisionRef.current = latest.revision;
          lastSyncedRef.current = JSON.stringify(latest.library);
          setLibrary(latest.library);
          setSyncStatus("ready");
          setToast("已同步 本地世界书的新变化");
        }
      }).catch(() => undefined);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [hydrated]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const filteredEntries = useMemo(() => entries.filter((entry) =>
    (category === "全部" || entry.type === category) && (!query.trim() || `${entry.title}${entry.subtitle}${entry.content}${entry.tags.join("")}`.toLowerCase().includes(query.toLowerCase()))
  ).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [entries, category, query]);

  const memoryPack = useMemo(() => view === "continue" ? assembleGenerationPrompt(compileTurnPack(library, world.id, turnAction, turnBudget)) : null, [view, library, world.id, turnAction, turnBudget]);

  function mutateWorld(mutator: (current: World) => World) {
    setLibrary((current) => ({ ...current, worlds: current.worlds.map((item) => item.id === current.activeWorldId ? updateWorkingCheckpoint(mutator(ensureWorldBranches(item, current.sessions))) : item) }));
  }
  function updateEntry(patch: Partial<WorldEntry>) {
    if (!selected) return;
    mutateWorld((current) => ({ ...current, entries: current.entries.map((entry) => entry.id === selected.id ? { ...entry, ...patch, updatedAt: new Date().toISOString() } : entry) }));
  }
  function renameSelectedEntry() {
    if (!selected) return;
    const title = window.prompt(`正式更改“${selected.title}”的名称（旧名会保留为历史别名）`, selected.title)?.trim();
    if (!title || title === selected.title) return;
    try {
      const renamed = renameWorldEntity(world, selected.id, title, activeCheckpoint(world)?.id ?? "", crypto.randomUUID(), revisionRef.current);
      mutateWorld(() => renamed);
      setToast(`已改名为“${title}”，旧名仍可检索`);
    } catch (error) { setToast(error instanceof Error ? error.message : "改名失败"); }
  }
  function editSecretFact(id: string, patch: Partial<NonNullable<WorldEntry["secretFacts"]>[number]>) {
    if (!selected) return;
    updateEntry({ secretFacts: (selected.secretFacts ?? []).map((fact) => fact.id === id ? { ...fact, ...patch } : fact) });
  }
  function addSecretFact() {
    if (!selected) return;
    updateEntry({ secretFacts: [...(selected.secretFacts ?? []), {
      id: makeId("secret"), text: "", knownBy: [], certainty: "confirmed", sourceEvidence: "", createdAt: new Date().toISOString(),
    }] });
  }
  function revealSecretFact(id: string) {
    if (!selected) return;
    const fact = selected.secretFacts?.find((item) => item.id === id);
    if (!fact || !window.confirm(`确定把这条秘密公开到“${selected.title}”的正文吗？`)) return;
    updateEntry({
      content: `${selected.content}\n\n- 【${fact.certainty === "confirmed" ? "已确认" : "待核对"}】${fact.text}`.trim(),
      secretFacts: selected.secretFacts?.filter((item) => item.id !== id),
    });
  }
  function createManualEntry() {
    const now = new Date().toISOString();
    const entry: WorldEntry = { id: makeId("entry"), type: "其他", title: "手动补充", subtitle: "用于纠正 AI 没有识别到的内容", content: "", tags: [], triggers: [], priority: 50, mode: "manual", pinned: false, createdAt: now, updatedAt: now };
    mutateWorld((current) => ({ ...current, entries: [entry, ...current.entries] }));
    setSelectedId(entry.id); setCategory("全部"); setView("memory"); setToast("已创建手动补充条目");
  }
  function deleteEntry() {
    if (!selected || !window.confirm(`确定删除“${selected.title}”吗？`)) return;
    const next = entries.filter((entry) => entry.id !== selected.id);
    mutateWorld((current) => ({ ...current, entries: next })); setSelectedId(next[0]?.id ?? "");
  }

  function switchWorld(worldId: string) {
    const target = library.worlds.find((item) => item.id === worldId);
    if (!target) return;
    const firstSession = library.sessions.find((session) => session.worldId === worldId);
    setLibrary((current) => ({ ...current, activeWorldId: worldId, worlds: current.worlds.map((item) => item.id === worldId ? ensureWorldBranches(item, current.sessions) : item) }));
    setSelectedId(target.entries[0]?.id ?? "");
    setSelectedSessionId(firstSession?.id ?? "");
    setCategory("全部");
    setQuery("");
    setWorldPanel(false);
    setView("inbox");
    setToast(`已切换到“${target.name}”`);
  }

  function createWorld() {
    const name = newWorldName.trim();
    if (!name) return;
    const now = new Date().toISOString();
    const worldId = makeId("world");
    const ruleId = makeId("entry");
    const nextWorld: World = {
      id: worldId,
      name,
      genre: "自定义 RPG 世界",
      premise: "导入第一段剧情后，AI 会从原文中整理这个世界的核心前提。",
      entries: [{
        id: ruleId,
        type: "规则",
        title: "叙事边界",
        subtitle: "可选：写下 AI 不能违背的规则",
        content: "尚未设定。",
        tags: ["核心"],
        triggers: [],
        priority: 100,
        mode: "always",
        pinned: true,
        createdAt: now,
        updatedAt: now,
      }],
    };
    setLibrary((current) => ({ ...current, activeWorldId: worldId, worlds: [...current.worlds, ensureWorldBranches(nextWorld)] }));
    setSelectedId(ruleId);
    setSelectedSessionId("");
    setCategory("全部");
    setNewWorldName("");
    setWorldPanel(false);
    setView("inbox");
    setToast(`新世界“${name}”已建立并自动保存`);
  }

  function addAgenda() {
    if (!agendaActor.trim() || !agendaObjective.trim()) { setToast("先填写行动者和目标"); return; }
    const split = (value: string) => value.split(/[,，;；\n]/).map((item) => item.trim()).filter(Boolean);
    mutateWorld((current) => createOffscreenAgenda(current, {
      actor: agendaActor, objective: agendaObjective, resources: split(agendaResources), obstacles: split(agendaObstacles), visibility: "gm_only",
    }));
    setAgendaActor(""); setAgendaObjective(""); setAgendaResources(""); setAgendaObstacles("");
    setToast("幕后目标已保存；时间仍停在当前节点");
  }

  function requestWorldAdvance() {
    const unit = world.clock?.tick ? world.clock.unit : advanceUnit;
    const label = advanceLabel.trim() || `第 ${(world.clock?.tick ?? 0) + advanceTicks} ${({ scene: "幕", day: "天", week: "周", month: "月" })[unit]}`;
    const prompt = [
      "请使用‘RPG 世界书’工具推进幕后世界，不要直接替我判定任何 NPC 必然成功。",
      `世界：${world.name}（world_id: ${world.id}）；当前世界线：${branch?.name ?? "主线"}。`,
      `拟推进：${advanceTicks} ${unit}；新的时间标记：${label}。`,
      "先调用 list_world_agendas 核对计划和真实 ID，再结合行动者资源、阻碍、对手反应、隐藏信息、环境与偶然因素，提出 progress / setback / stalled / completed / failed 等结果。",
      "每项给出具体经过和因果依据；进度六格只是压力，不等于自动成功。幕后秘密设为 gm_only，并注明知情者。",
      "最后只调用 prepare_world_advance 展示审核卡，由我决定哪些结果真的写入。",
    ].join("\n");
    void copyText(prompt, "幕后推进指令已复制，粘贴到 MCP 客户端 即可生成审核卡");
  }

  async function deleteWorld(worldId: string) {
    if (library.worlds.length <= 1) { setToast("至少需要保留一个世界"); return; }
    if (deleteBusyRef.current || !hydrated) return;
    const target = library.worlds.find((item) => item.id === worldId);
    if (!target) { setToast("找不到目标世界，请刷新后重试"); return; }
    if (!window.confirm(`确定删除“${target.name}”及其全部本地记录吗？建议先导出备份。`)) return;
    deleteBusyRef.current = true;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    setSyncStatus("saving");
    try {
      // Deletion is a small, versioned server operation. Switching worlds may have
      // pending local changes whose full-library PUT exceeds the upload limit.
      const latestResponse = await fetch("/api/library", { cache: "no-store" });
      if (!latestResponse.ok) throw new Error("无法读取最新本地世界书");
      const latest = await latestResponse.json() as CloudLibraryResponse;
      if (!latest.library) throw new Error("本地存档为空，请稍后重试");
      const cloudTarget = latest.library.worlds.find((item) => item.id === worldId);
      if (!cloudTarget || cloudTarget.name !== target.name) throw new Error("目标世界已变化，请刷新后重新核对");
      if (latest.library.worlds.length <= 1) throw new Error("至少需要保留一个世界");
      const response = await fetch("/api/library", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ world_id: worldId, expected_revision: latest.revision }),
      });
      if (response.status === 409) {
        throw new Error("本地版本已更新，请核对后重试删除");
      }
      if (!response.ok) {
        const failure = await response.json() as { error?: string };
        throw new Error(failure.error || "本地删除失败");
      }
      const saved = await response.json() as CloudLibraryResponse;
      if (!saved.library || saved.library.worlds.some((item) => item.id === worldId)) throw new Error("本地未确认删除，请刷新检查存档");
      const hadLocalChanges = JSON.stringify(libraryRef.current) !== lastSyncedRef.current;
      const nextLibrary = hadLocalChanges ? mergeLibraries(libraryRef.current, saved.library) : saved.library;
      revisionRef.current = saved.revision;
      lastSyncedRef.current = JSON.stringify(saved.library);
      libraryRef.current = nextLibrary;
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(nextLibrary)); } catch { /* 本地已删除，本地缓存下次重新读取 */ }
      setLibrary(nextLibrary);
      setSyncStatus(hadLocalChanges ? "offline" : "ready");
      const next = nextLibrary.worlds.find((item) => item.id === nextLibrary.activeWorldId) ?? nextLibrary.worlds[0];
      setSelectedId(next.entries[0]?.id ?? "");
      setSelectedSessionId(nextLibrary.sessions.find((session) => session.worldId === next.id)?.id ?? "");
      setToast("世界已从本地删除");
    } catch (error) {
      setSyncStatus(JSON.stringify(libraryRef.current) === lastSyncedRef.current ? "ready" : "offline");
      setToast(error instanceof Error ? error.message : "删除失败，世界书未改动");
    } finally {
      deleteBusyRef.current = false;
    }
  }

  function forkBranch() {
    const name = newBranchName.trim();
    if (!name) { setToast("先给新世界线起个名字"); return; }
    mutateWorld((current) => createStoryBranch(ensureWorldBranches(current, library.sessions), name));
    setNewBranchName("");
    setView("continue");
    setToast(`已从当前存档点建立“${name}”`);
  }

  function forkFromCheckpoint(checkpointId: string) {
    const name = newBranchName.trim() || `${branch?.name ?? "主线"}的另一种走向`;
    mutateWorld((current) => createStoryBranch(ensureWorldBranches(current, library.sessions), name, checkpointId));
    setNewBranchName("");
    setView("continue");
    setToast(`已从选定存档点建立“${name}”`);
  }

  function selectBranch(branchId: string) {
    const target = world.branches?.find((item) => item.id === branchId);
    if (!target) return;
    mutateWorld((current) => switchStoryBranch(current, branchId));
    setSelectedId(target.checkpoints.find((item) => item.id === target.headId)?.entries[0]?.id ?? "");
    setSelectedSessionId(target.checkpoints.find((item) => item.id === target.headId)?.sessionIds.at(-1) ?? "");
    setToast(`已切换到“${target.name}”`);
  }

  function undoTurn() {
    try {
      const rewound = rewindStoryBranch(world);
      mutateWorld(() => rewound);
      setSelectedId(rewound.entries[0]?.id ?? "");
      setSelectedSessionId(activeCheckpoint(rewound)?.sessionIds.at(-1) ?? "");
      setToast("已撤回当前世界线的上一轮");
    } catch (error) { setToast(error instanceof Error ? error.message : "无法撤回"); }
  }

  async function readImportFile(file?: File) {
    if (!file) return;
    if (file.size > 2_000_000) { setToast("单次文件请控制在 2 MB 以内"); return; }
    try { setImportText(await file.text()); setSourceName(file.name); }
    catch { setToast("无法读取这个文件"); }
  }
  function onDrop(event: DragEvent<HTMLDivElement>) { event.preventDefault(); void readImportFile(event.dataTransfer.files?.[0]); }
  function loadExample() {
    setSourceName("示例对话.txt");
    setImportText("旁白：退潮钟第一次响起。你跟随艾拉拉穿过雾港下城的锈桥，来到旧海关门前。\n艾拉拉：第三把钥匙不在这里。去无名酒馆，找那个从不点灯的老板。\n玩家：洛恩还在旧灯塔吗？\n艾拉拉：商会已经发现他了。午夜前把他带走，否则灰潮卫队会封锁灯塔。\n旁白：她说话时，左手的黑曜石戒指短暂发出蓝光。你意识到无眠黑戒可能与她的戒指产生了共鸣。");
  }

  async function copyStoryPrompt() {
    if (!importText.trim()) { setToast("请先粘贴剧情或导入文本文件"); return; }
    const mutationId = makeId("story");
    const prompt = [
      "请使用“RPG 世界书”工具处理下面这段新剧情。",
      `目标世界：${world.name}（world_id: ${world.id}）`,
      `当前世界线：${branch?.name ?? "主线"}（branch_id: ${world.activeBranchId ?? "请从世界书读取"}）`,
      `来源：${sourceName}`,
      `mutation_id：${mutationId}`,
      "请用本世界 world_id 搜索并读取相关实体。尽量为原子事实标明 certainty（confirmed/claim/inference/disputed）、memory_kind（fixed/state/event）、tier（low/medium/high）、applies_to 和 known_by；缺失字段由工具按安全默认值补全，不能把未知内容当作确认事实。位置、持有者、伤势或任务进度的明确变化写入 state_changes（subject/field/from/to/evidence），同一状态请复用位置、持有者、伤势、任务状态、关系等字段名。先准备当前续玩包并核对现状与证据，再调用 save_story_update 自动检查保存，保留返回的读取版本与存档点。需要核对时说明原因，不自动弹审核卡；无新变化时跳过。",
      "",
      "--- 新剧情开始 ---",
      importText.trim(),
      "--- 新剧情结束 ---",
    ].join("\n");
    try {
      await navigator.clipboard.writeText(prompt);
      setToast("整理指令已复制，请粘贴到 MCP 客户端");
    } catch {
      setToast("无法自动复制，请手动复制剧情后交给 MCP 客户端");
    }
  }

  async function copyText(text: string, message: string) {
    try { await navigator.clipboard.writeText(text); setToast(message); }
    catch { setToast("复制失败，请手动选择文本"); }
  }
  function exportBackup() { downloadText(`Worldbook-${world.name}-备份.json`, JSON.stringify(library, null, 2), "application/json"); setToast("完整 JSON 备份已导出"); }
  async function importBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = ""; if (!file) return;
    try { const data = normalizeLibrary(JSON.parse(await file.text())); if (!data) throw new Error(); replaceBackupRef.current = true; pendingSaveRef.current = null; setLibrary(data); setToast("备份已恢复，正在同步本地"); }
    catch { setToast("这不是有效的世界书备份"); }
  }

  const nav: { id: View; glyph: string; label: string; meta?: string }[] = [
    { id: "inbox", glyph: "入", label: "概览" },
    { id: "memory", glyph: "忆", label: "世界书", meta: `${entries.length}` },
    { id: "ledger", glyph: "态", label: "当前状态", meta: `${states.length}` },
    { id: "sessions", glyph: "录", label: "原始记录", meta: `${worldSessions.length}` },
    { id: "continue", glyph: "续", label: "继续游戏" },
    { id: "offscreen", glyph: "幕", label: "幕后世界" },
    { id: "recap", glyph: "回", label: "时间线" },
    { id: "local", glyph: "存", label: "设置" },
  ];

  const offscreenQueue = view === "offscreen" ? offscreenFollowup(library, world) : undefined;
  const primaryViews: View[] = ["inbox", "memory", "offscreen", "recap", "local"];
  const activeNav = ["ledger"].includes(view) ? "memory" : view === "sessions" ? "recap" : view === "continue" ? "inbox" : view;

  const syncCopy: Record<SyncStatus, string> = {
    loading: "正在读取本地世界书…",
    ready: "已同步到私有本地",
    saving: "正在同步变化…",
    offline: "本地未同步 · 可重试保存",
    conflict: "正在合并另一端的变化…",
  };

  return (
    <main className="studio-shell">
      <aside className="studio-rail">
        <a className="studio-brand" href="/" aria-label="Worldbook 世界总览"><img src="/favicon.svg" alt="" width="42" height="42" /><div><strong>{BRAND_NAME}</strong><small>{BRAND_NICKNAME} · 世界档案馆</small></div></a>
        <button className="active-world" onClick={() => setWorldPanel(true)}><span className="world-tile">{world.name[0]}</span><span><small>当前世界</small><strong>{world.name}</strong><em>{world.genre}</em></span><b>⌄</b></button>
        <nav className="studio-nav" aria-label="世界书导航">{nav.filter((item) => primaryViews.includes(item.id)).map((item) => <button key={item.id} className={activeNav === item.id ? "active" : ""} aria-current={activeNav === item.id ? "page" : undefined} onClick={() => setView(item.id)}><NavIcon name={item.id} /><span><strong>{item.label}</strong>{item.meta && <small>{item.meta}</small>}</span></button>)}</nav>
        <a className="guide-link" href="/guide">使用指南 <span aria-hidden="true">↗</span></a>
        <div className="rail-explainer"><NavIcon name="lock" /><p>RPG 存档与规则 <span className="rail-version">{APP_RELEASE}</span></p></div>
        <div className="save-status" data-status={syncStatus} role="status"><span className="status-dot" />{hydrated ? syncCopy[syncStatus] : syncCopy.loading}</div>
      </aside>

      <section className="studio-main">
        <div className="workspace-bar"><div><strong>{world.name}</strong><span>/</span><span>{nav.find((item) => item.id === view)?.label}</span></div><div className="workspace-context"><button type="button" className="mode-chip" onClick={() => setView("local")}><span className="status-dot" />{world.savePolicy?.mode === "manual" ? "手动存档" : "智能存档"}</button><span className="branch-label"><NavIcon name="branch" />{branch?.name ?? "主线"}</span></div></div>
        {["memory", "ledger"].includes(view) && <nav className="section-tabs" aria-label="世界书视图">{([{ id: "memory", label: "条目目录" }, { id: "ledger", label: "当前状态" }] as const).map((tab) => <button key={tab.id} className={view === tab.id ? "active" : ""} onClick={() => setView(tab.id)}>{tab.label}</button>)}</nav>}
        {["recap", "sessions"].includes(view) && <nav className="section-tabs" aria-label="时间线视图"><button className={view === "recap" ? "active" : ""} onClick={() => setView("recap")}>剧情回顾</button><button className={view === "sessions" ? "active" : ""} onClick={() => setView("sessions")}>原始记录</button></nav>}
        {view === "inbox" && <>
          <header className="archive-heading"><div><span className="overline">WORLDBOOK / THE WORLD ARCHIVE</span><h1>每个世界，都有来路。</h1><p>翻到上次停下的地方，故事接着写。</p></div><button className="secondary-button" onClick={() => setWorldPanel(true)}>＋ 管理世界</button></header>
          <section className="world-shelf" aria-label="我的世界">{library.worlds.map((item, index) => {
            const head = activeCheckpoint(item);
            const latest = library.sessions.filter((session) => session.worldId === item.id && (!head || head.sessionIds.includes(session.id)) && session.recordKind !== "rules").sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
            return <button key={item.id} className={`archive-volume ${item.id === world.id ? "selected" : ""}`} aria-pressed={item.id === world.id} onClick={() => switchWorld(item.id)}><div className="volume-top"><span>VOL. {String(index + 1).padStart(2, "0")}</span><span>{item.id === world.id ? "正在翻阅" : "打开档案 ↗"}</span></div><div className="volume-title"><small>{item.genre || "独立世界"}</small><h2>{item.name}</h2></div><footer><span>{item.branches?.find((b) => b.id === item.activeBranchId)?.name ?? "主线"}</span><span>{latest ? displayDate(latest.createdAt) : "等待第一篇记录"}</span></footer></button>;
          })}</section>
          <section className="reading-bookmark" aria-label="当前世界进度"><div className="bookmark-main"><span className="overline">继续这一页 · {branch?.name ?? "主线"}</span><h2>{world.name}</h2><p className="bookmark-scene">{checkpoint?.currentScene || worldSessions[0]?.currentScene || "第一幕尚未开始。把故事带来，Worldbook 会收好它。"}</p><div className="bookmark-meta"><span>{checkpoint?.clock?.label ?? "时间未记录"}</span><button onClick={() => setView("sessions")}>{worldSessions.length} 篇记录</button><button onClick={() => setView("memory")}>{entries.length} 条记忆</button></div></div><aside><span className="overline">下一步</span><p>{checkpoint?.continuation?.pending_choice || checkpoint?.continuation?.awaiting || "尚无已登记的待选择事项"}</p><button className="merge-button" onClick={() => void copyText(`请使用 Worldbook 的 resume_world 接续“${world.name}”（world_id: ${world.id}），先核对规则、待存批次和待选择事项，再继续剧情。`, "续玩指令已复制，粘贴到 MCP 客户端 即可接续")}>复制续玩指令 <span>↗</span></button><button className="text-link" onClick={() => setView("continue")}>查看续玩包 →</button></aside></section>
          <div className="archive-tools" data-status={syncStatus}><span><span className="status-dot" />{hydrated ? syncCopy[syncStatus] : syncCopy.loading}</span><div><button onClick={() => setView("ledger")}>当前状态</button><button onClick={() => setView("offscreen")}>幕后世界</button><button onClick={() => setView("recap")}>剧情回顾</button></div></div>
          <details className="import-drawer"><summary><span><span className="drawer-icon">＋</span><strong>导入新剧情</strong><small>补入旧对话、文本或设定</small></span><b><span className="drawer-closed">展开 ↘</span><span className="drawer-open">收起 ↗</span></b></summary>

          <section className="ingest-card" onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
            <div className="ingest-toolbar"><div><span className="source-icon">文</span><span><strong>{sourceName}</strong><small>{importText ? `${importText.length.toLocaleString()} 字符 · 约 ${estimateTokens(importText).toLocaleString()} tokens` : "支持 .txt、.md 与聊天导出文本"}</small></span></div><div><button onClick={loadExample}>填入示例</button><button onClick={() => fileRef.current?.click()}>导入文件</button><input ref={fileRef} hidden type="file" accept=".txt,.md,.json,text/plain,text/markdown,application/json" onChange={(event) => void readImportFile(event.target.files?.[0])} /></div></div>
            <textarea aria-label="新剧情文本" value={importText} onChange={(event) => { setImportText(event.target.value); setSourceName("粘贴的剧情文本"); }} placeholder={"在这里粘贴新剧情…\n\n对话、旁白、设定和任务进度都可以，不需要提前分类。"} onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") void copyStoryPrompt(); }} />
            <footer><div className="privacy-line"><span>存</span><p><strong>核对后收进世界书</strong><small>复制给 MCP 客户端，按当前世界的保存规则核对并写入。</small></p></div><button className="analyze-button" onClick={() => void copyStoryPrompt()} disabled={!importText.trim()}>复制整理指令 <span>→</span></button></footer>
          </section>
          <div className="flow-strip"><NavIcon name="lock" /><span>只整理变化，保留原文。按这个世界的存档方式处理。</span></div>
          </details>
          {worldSessions.length > 0 && <section className="recent-block"><div className="section-title"><div><span className="overline">RECENT CHAPTERS</span><h2>最近写下的篇章</h2></div><button onClick={() => setView("sessions")}>查看全部 →</button></div><div className="recent-grid">{worldSessions.slice(0, 3).map((session) => <button key={session.id} onClick={() => { setSelectedSessionId(session.id); setView("sessions"); }}><span className="record-mark">录</span><span><small>{displayDate(session.createdAt)} · {session.sourceName}</small><strong>{session.title}</strong><p>{session.summary}</p><em>写入 {session.changeCount} 项记忆</em></span></button>)}</div></section>}
        </>}

        {view === "memory" && <div className="memory-view"><header className="page-head compact"><div><span className="overline">WORLD MEMORY</span><h1>世界书</h1><p>人物、地点与约定，在这里各归其位。</p></div><button className="secondary-button" onClick={createManualEntry}>＋ 手动补充</button></header><div className="memory-toolbar"><div className="category-pills"><button className={category === "全部" ? "active" : ""} onClick={() => setCategory("全部")}>全部 {entries.length}</button>{ENTRY_TYPES.map((type) => entries.some((entry) => entry.type === type) && <button key={type} className={category === type ? "active" : ""} onClick={() => setCategory(type)}>{type} {entries.filter((entry) => entry.type === type).length}</button>)}</div><input value={query} onChange={(event) => setQuery(event.target.value)} aria-label="搜索世界书" placeholder="搜索人物、地点、规则…" /></div><div className="memory-layout"><div className="memory-list">{filteredEntries.map((entry) => <button key={entry.id} className={selected?.id === entry.id ? "active" : ""} onClick={() => setSelectedId(entry.id)}><span className={`memory-glyph ${TYPE_META[entry.type].color}`}>{TYPE_META[entry.type].glyph}</span><span><small>{entry.type}{entry.pinned ? " · 已置顶" : ""}</small><strong>{entry.title}</strong><p>{entry.subtitle || entry.content.slice(0, 70)}</p><em>{entry.tags.map((tag) => `#${tag}`).join("  ")}</em></span></button>)}</div>{selected ? <article className="memory-editor" id="memory-document"><div className="document-toolbar"><span>{selected.type} · {entryTier(selected) === "high" ? "核心必读" : entryTier(selected) === "medium" ? "场景相关" : "按需查阅"}{selected.visibility === "gm_only" ? " · GM 暗档" : ""}</span><button className="plain-button" onClick={() => setEditingMemory(!editingMemory)}>{editingMemory ? "返回阅读" : "编辑条目"}</button></div>{editingMemory ? <><div className="editor-top"><span className={`memory-glyph large ${TYPE_META[selected.type].color}`}>{TYPE_META[selected.type].glyph}</span><div><label>分类<select value={selected.type} onChange={(event) => updateEntry({ type: event.target.value as EntryType })}>{ENTRY_TYPES.map((type) => <option key={type}>{type}</option>)}</select></label><button onClick={deleteEntry}>删除</button></div></div><div className="canonical-title"><input className="memory-title-input" value={selected.title} readOnly aria-label="实体正式名称" /><button type="button" onClick={renameSelectedEntry}>正式改名</button></div><input className="memory-subtitle-input" value={selected.subtitle} onChange={(event) => updateEntry({ subtitle: event.target.value })} placeholder="一句话定位" /><label className="memory-content"><span>记忆内容（原文标记区分事实、声称与推测）</span><textarea value={selected.content} onChange={(event) => updateEntry({ content: event.target.value })} /></label><label className="tag-input"><span>标签（逗号分隔）</span><input value={selected.tags.join("，")} onChange={(event) => updateEntry({ tags: event.target.value.split(/[,，]/).map((item) => item.trim()).filter(Boolean) })} /></label><div className="editor-save"><span className="status-dot" />{syncCopy[syncStatus]}</div></> : <><header className="document-heading"><span className="overline">WORLD ARCHIVE / {selected.type}</span><h2>{selected.title}</h2>{selected.subtitle && <p>{selected.subtitle}</p>}</header><div className="document-body">{selected.content.split(/\n\s*\n/).map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div><footer className="document-footer"><span>更新于 {displayDate(selected.updatedAt)}</span><span>{selected.content.length.toLocaleString()} 字符 · 条目正文</span></footer></>}</article> : <div className="no-selection">选择一项记忆查看详情</div>}</div></div>}
        {view === "memory" && selected && <details className="memory-policy" key={selected.id}>
          <summary>分类与读取规则 <span>已自动设置，需要纠正时再调整</span></summary>
          <div className="policy-grid">
            <label>优先级<select value={entryTier(selected)} onChange={(event) => updateEntry({ tier: event.target.value as WorldEntry["tier"] })}><option value="high">高 · 必读</option><option value="medium">中 · 场景相关时读</option><option value="low">低 · 检索时读</option></select></label>
            <label>记忆性质<select value={selected.memoryKind ?? "fixed"} onChange={(event) => updateEntry({ memoryKind: event.target.value as WorldEntry["memoryKind"] })}><option value="fixed">固定设定</option><option value="state">当前状态</option><option value="event">历史事件</option></select></label>
            <label>确定程度<select value={selected.certainty ?? "confirmed"} onChange={(event) => updateEntry({ certainty: event.target.value as WorldEntry["certainty"] })}><option value="confirmed">已确认</option><option value="claim">角色声称</option><option value="inference">推测</option><option value="disputed">争议</option></select></label>
            <label>正文可见范围<select value={selected.visibility ?? "public"} onChange={(event) => updateEntry({ visibility: event.target.value as WorldEntry["visibility"] })}><option value="public">玩家可见</option><option value="gm_only">GM 暗档 · 玩家未知</option></select></label>
            <label>涉及人物、地点或任务<input value={(selected.appliesTo ?? []).join("，")} onChange={(event) => updateEntry({ appliesTo: event.target.value.split(/[,，]/).map((name) => name.trim()).filter(Boolean) })} placeholder="逗号分隔；留空表示全局" /></label>
            <label>知情者<input value={(selected.knownBy ?? []).join("，")} onChange={(event) => updateEntry({ knownBy: event.target.value.split(/[,，]/).map((name) => name.trim()).filter(Boolean) })} placeholder="哪些角色知道这件事" /></label>
            <label>原文证据<input value={selected.sourceEvidence ?? ""} onChange={(event) => updateEntry({ sourceEvidence: event.target.value })} placeholder="自动提取的证据或手动修正" /></label>
          </div>
        </details>}
        {view === "memory" && selected && <details className="memory-policy secret-editor" key={`secrets-${selected.id}`}>
          <summary>GM 暗档事实 · {selected.secretFacts?.length ?? 0} 条 <span>公开正文与秘密分别保存</span></summary>
          <p>这些事实供 GM 判断世界反应。知情者之外的 NPC 不能直接使用；要揭示给玩家时，点“公开这条”。</p>
          <div className="secret-fact-list">{(selected.secretFacts ?? []).map((fact) => <article key={fact.id} className="secret-fact">
            <label>秘密内容<textarea value={fact.text} onChange={(event) => editSecretFact(fact.id, { text: event.target.value })} /></label>
            <label>知情者（逗号分隔）<input value={fact.knownBy.join("，")} onChange={(event) => editSecretFact(fact.id, { knownBy: event.target.value.split(/[,，]/).map((name) => name.trim()).filter(Boolean) })} placeholder="例如：沈昭月、妖皇" /></label>
            <div><button type="button" onClick={() => revealSecretFact(fact.id)}>公开这条</button><button type="button" onClick={() => updateEntry({ secretFacts: selected.secretFacts?.filter((item) => item.id !== fact.id) })}>删除这条</button></div>
          </article>)}</div>
          <button className="secondary-button" type="button" onClick={addSecretFact}>＋ 增加秘密事实</button>
        </details>}
        {view === "ledger" && <div className="ledger-view">
          <header className="page-head compact"><div><span className="overline">CURRENT STATE</span><h1>当前状态账本</h1><p>位置、持有者、伤势和任务进度由确认过的原文变化更新；历史仍保留，方便查错。</p></div></header>
          <section className="ledger-grid">{states.length ? states.map((state) => <article key={state.id}><small>{state.subject} · {state.field}</small><strong>{state.to}</strong><p>上一步：{state.from}</p><em>原文：{state.evidence || "未附证据"}</em></article>) : <div className="no-selection">导入并审核一段明确的状态变化后，这里会自动出现记录。</div>}</section>
          {!!world.stateEvents?.length && <details className="ledger-history"><summary>查看全部状态变化（{world.stateEvents.length}）</summary><div>{[...world.stateEvents].reverse().map((event) => <p key={event.id}><strong>{event.subject} · {event.field}</strong> {event.from} → {event.to} <small>{displayDate(event.createdAt)}</small></p>)}</div></details>}
        </div>}

        {view === "sessions" && <div className="records-view"><header className="page-head compact"><div><span className="overline">SOURCE ARCHIVE</span><h1>原始剧情记录</h1><p>每次导入的原文都完整保留。AI 摘要只是索引，原文才是最终证据。</p></div><button className="secondary-button" onClick={() => setView("inbox")}>＋ 导入新剧情</button></header><div className="records-layout"><div className="record-list">{recordSessions.map((session) => <button key={session.id} className={selectedSession?.id === session.id ? "active" : ""} onClick={() => setSelectedSessionId(session.id)}><small>{displayDate(session.createdAt)} · {session.sourceName}{!worldSessions.some((item) => item.id === session.id) ? " · 另一世界线" : ""}</small><strong>{session.title}</strong><p>{session.summary}</p><span>写入 {session.changeCount} 项世界记忆</span></button>)}</div>{selectedSession ? <article className="record-detail"><span className="overline">SESSION RECORD</span><h2>{selectedSession.title}</h2><div className="record-meta"><span>{displayDate(selectedSession.createdAt)}</span><span>{selectedSession.rawText.length.toLocaleString()} 字符</span><span>{selectedSession.changeCount} 项变化</span></div><section><h3>AI 摘要</h3><p>{selectedSession.summary}</p></section><section><h3>当前场景</h3><p>{selectedSession.currentScene}</p></section><section><h3>未解决线索</h3><ul>{selectedSession.openThreads.map((item) => <li key={item}>{item}</li>)}</ul></section><details><summary>查看完整原文</summary><pre>{selectedSession.rawText}</pre></details></article> : <div className="no-selection">还没有剧情记录</div>}</div></div>}

        {view === "continue" && memoryPack && <div className="continue-view">
          <header className="page-head"><div><span className="overline">CONTINUE PLAYING</span><h1>一键继续游戏</h1><p>输入这轮想做什么，系统会把必读规则、待选择、当前状态和相关记忆组装成一份提示词。复制后先让 MCP 客户端 接档核对本地最新进度。</p></div></header>
          <label className="turn-action"><span>玩家这轮要做什么？</span><input value={turnAction} onChange={(event) => setTurnAction(event.target.value)} placeholder="例如：去无名酒馆向艾拉拉兑现交易" /></label>
          <details className="context-audit"><summary>高级检查设置</summary><label className="turn-budget"><span>记忆包预算</span><select value={turnBudget} onChange={(event) => setTurnBudget(Number(event.target.value))}><option value={6000}>6,000 · 精简</option><option value={12000}>12,000 · 常规</option><option value={16000}>16,000 · 默认</option><option value={24000}>24,000 · 扩展</option></select><small>token 为估算；当前 HEAD 和主角状态优先保留。</small></label></details>
          <div className="pack-layout"><section className="pack-card">
            <header><div><span className="pack-seal">续</span><span><small>{world.name} · {branch?.name ?? "主线"}</small><strong>本轮续玩记忆包</strong></span></div><div><span>{memoryPack.required_ids.length} 项必读 · {memoryPack.related_ids.length} 项相关</span><span>约 {(turnView === "gm" ? memoryPack.generation_prompt.estimated_tokens : memoryPack.player_estimated_tokens).toLocaleString()} / {turnBudget.toLocaleString()} tokens</span></div></header>
            {memoryPack.over_budget && <p className="pack-warning">有内容被摘录或未装入，请查看下方选取检查。相关规则和暗档未读全时，先补读再推进。</p>}
            <div className="pack-view-toggle"><button className={turnView === "gm" ? "active" : ""} onClick={() => setTurnView("gm")}>GM 完整包</button><button className={turnView === "player" ? "active" : ""} onClick={() => setTurnView("player")}>玩家可见预览</button></div>
            <details className="context-audit"><summary>选取检查 · {memoryPack.context_manifest.selection.length} 项 · {memoryPack.context_manifest.read_before_play.length} 项需要补读</summary>
              {memoryPack.hard_pin_over_budget && <p role="alert">当前 HEAD 与主角状态本身已超过预算，请检查是否存在过长的场景、线索或状态文本。</p>}
              <p>下列条目显示为何入包或省略。摘录不代表完整条目；GM 暗档仅供主持判断。</p>
              <div className="context-audit-table"><table><thead><tr><th>内容</th><th>处理</th><th>原因</th><th>引用</th></tr></thead><tbody>{memoryPack.context_manifest.selection.filter((item) => turnView === "gm" || item.visibility !== "gm_only").map((item, index) => <tr key={`${item.id}-${item.layer}-${index}`}><td>{item.title}{item.visibility === "gm_only" && <small> · GM</small>}</td><td>{item.status === "included" ? "已装入" : item.status === "excerpt" ? "摘录" : "未装入"}</td><td>{item.reason}</td><td>{item.id ? <button type="button" className="context-ref" onClick={() => void copyText(`fetch(${JSON.stringify({ id: item.id })})`, "补读引用已复制")}>复制引用</button> : "—"}</td></tr>)}</tbody></table></div>
              <button type="button" className="plain-button" onClick={() => void copyText(JSON.stringify(memoryPack.context_manifest.read_before_play, null, 2), "补读清单已复制")}>复制补读清单</button>
            </details>
            <textarea readOnly value={turnView === "gm" ? memoryPack.text : memoryPack.player_text} />
            <footer><button className="plain-button" onClick={() => downloadText(`${world.name}-${turnView === "gm" ? "GM续玩包" : "玩家已知记忆"}.md`, turnView === "gm" ? memoryPack.text : memoryPack.player_text)}>下载 .md</button><button className="merge-button" onClick={() => void copyText(turnView === "gm" ? memoryPack.text : memoryPack.player_text, "本轮记忆包已复制")}>{turnView === "gm" ? "复制给 MCP 客户端 继续游戏" : "复制玩家可见记忆"} <span>→</span></button></footer>
          </section><aside className="pack-help"><span>◆</span><h3>开始前读，结束后核对</h3><p>先固定当前世界线、主角状态与时间，再加载相关人物、暗档和计划。核心规则优先，旧事按相关性加入。</p><ol><li>输入玩家行动，选择预算并检查补读项</li><li>交给 MCP 客户端 继续演绎</li><li>生成后请它调用 validate_turn 核对状态与核心规则</li></ol><div><strong>声称不会自动变成事实</strong><p>角色知道什么、原文确认了什么，会一起写在记忆包里。</p></div></aside></div>
        </div>}

        {view === "local" && <div className="local-view"><header className="page-head compact"><div><span className="overline">LOCAL DATA</span><h1>本地存档与备份</h1><p>世界记忆和剧情原文会在你的本地服务中同步；本地浏览器只保留离线缓存，JSON 仍可作为独立灾备。</p></div></header><div className="local-grid"><StoragePanel worldId={world.id} /><section className="storage-card"><span className="storage-icon">存</span><div><small>当前本地存档</small><h2>{world.name}</h2><p>{entries.length} 项世界记忆 · {worldSessions.length} 条原始剧情</p></div><span className="local-ok"><i className="status-dot" />{syncCopy[syncStatus]}</span></section><section className="settings-card"><h3>世界基本信息</h3><label><span>存档方式</span><select value={world.savePolicy?.mode ?? "smart"} onChange={(event) => { const mode = event.target.value as "manual" | "smart"; mutateWorld((current) => ({...current, savePolicy:{mode,version:(current.savePolicy?.version ?? 0)+1,updatedAt:new Date().toISOString()}})); }}><option value="smart">智能保存：事件结果或关键变化时归档</option><option value="manual">手动保存：只在我要求时保存</option></select></label><p>每个世界独立记住选择；说“别存”时优先暂停本批。普通对话不用每次存档。</p><label><span>当前主角（续玩时固定载入）</span><select value={world.protagonistId ?? ""} onChange={(event) => mutateWorld((current) => ({ ...current, protagonistId: event.target.value || undefined }))}><option value="">尚未指定</option>{entries.filter((entry) => entry.type === "角色").map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></label><label><span>世界名称</span><input value={world.name} onChange={(event) => mutateWorld((current) => ({ ...current, name: event.target.value }))} /></label><label><span>题材</span><input value={world.genre} onChange={(event) => mutateWorld((current) => ({ ...current, genre: event.target.value }))} /></label><label><span>世界前提</span><textarea value={world.premise} onChange={(event) => mutateWorld((current) => ({ ...current, premise: event.target.value }))} /></label></section><section className="backup-card"><h3>迁移与灾备</h3><p>本地会自动同步；JSON 备份用于误删恢复或离线留档。</p>{syncStatus === "offline" && <button onClick={() => setSyncAttempt((value) => value + 1)}><span>↻</span><strong>立即重试同步</strong><small>保存当前尚未同步的修改</small></button>}<button onClick={exportBackup}><span>↓</span><strong>导出 JSON 备份</strong><small>包含全部世界、原始剧情与记忆</small></button><button onClick={() => backupRef.current?.click()}><span>↑</span><strong>恢复 JSON 备份</strong><small>恢复后会同步替换本地世界书</small></button><input hidden ref={backupRef} type="file" accept="application/json,.json" onChange={importBackup} /></section><section className="model-card"><div className="model-light ready"><span className="status-dot" /></div><div><small>AI 整理方式</small><h3>由 MCP 客户端 直接处理</h3><p>在 MCP 客户端 中继续你的冒险，Worldbook 保存世界记忆。每个世界记住自己的存档方式；需要核对的冲突会说明原因。</p></div></section></div></div>}
        {view === "offscreen" && <div className="offscreen-view">
          <header className="page-head compact"><div><span className="overline">WORLD IN MOTION</span><h1>幕后世界</h1><p>NPC 和势力有自己的目标。已保存的相关事件会提醒 MCP 客户端 检查计划；场外结果仍经审核确认，不因对话轮数推进。</p></div></header>
          <div className="offscreen-clock"><strong>{world.clock?.label ?? "开局"}</strong><span>累计 {world.clock?.tick ?? 0} {({ scene: "幕", day: "天", week: "周", month: "月" })[world.clock?.unit ?? "scene"]} · 当前世界线：{branch?.name ?? "主线"}</span></div>
          <section className="offscreen-panel"><h2>事件带来的待检查计划{offscreenQueue ? ` · ${offscreenQueue.pending_count}` : ""}</h2>
            {offscreenQueue ? <><p className="muted-copy">这些是需要核对的线索，还不代表 NPC 已行动或知道了消息。MCP 客户端 接档时会收到同样的提醒。</p><div className="offscreen-history">{offscreenQueue.candidates.map(item => <article key={`${item.source_session_id}:${item.agenda_id}`}><strong>{item.actor}</strong><p>{item.objective}</p><small>{item.reason} · {library.sessions.find(s => s.id === item.source_session_id)?.title ?? "已保存事件"}</small></article>)}</div></> : <p className="muted-copy">目前没有相关事件待检查。有已登记目标时，相关人物的事件或明确的时间经过会带来提醒。</p>}
          </section>
          <section className="offscreen-panel"><h2>正在进行的幕后目标</h2>
            {(world.agendas ?? []).length ? <div className="agenda-list">{(world.agendas ?? []).map((agenda) => <article key={agenda.id}>
              <div><strong>{agenda.actor}</strong><span>{agenda.visibility === "gm_only" ? "GM 暗档" : "玩家已知"} · {agenda.status === "active" ? "进行中" : agenda.status === "completed" ? "已完成" : "已失败"}</span></div>
              <p>{agenda.objective}</p><div className="agenda-progress" aria-label={`进度 ${agenda.progress} / 6`}><span style={{ width: `${agenda.progress / 6 * 100}%` }} /></div>
              <small>行动进度 {agenda.progress}/6 · 满格也不保证成功</small>
              <p className="agenda-meta">可用资源：{agenda.resources.join("、") || "未记录"}<br />当前阻碍：{agenda.obstacles.join("、") || "未记录"}</p>
            </article>)}</div> : <p className="muted-copy">还没有幕后目标。先给一个 NPC 或势力设定行动方向。</p>}
          </section>
          <section className="offscreen-panel"><h2>新增幕后目标</h2><div className="agenda-form">
            <label>行动者<input value={agendaActor} onChange={(event) => setAgendaActor(event.target.value)} placeholder="例如：妖皇、灰潮商会" /></label>
            <label>想达成什么<input value={agendaObjective} onChange={(event) => setAgendaObjective(event.target.value)} placeholder="例如：查清外来剑修的血脉" /></label>
            <label>手上有哪些资源<input value={agendaResources} onChange={(event) => setAgendaResources(event.target.value)} placeholder="情报网，侍卫，旧交" /></label>
            <label>面临哪些阻碍<input value={agendaObstacles} onChange={(event) => setAgendaObstacles(event.target.value)} placeholder="信息不足，对手警觉，时间紧迫" /></label>
            <button onClick={addAgenda} disabled={!agendaActor.trim() || !agendaObjective.trim()}>保存目标</button>
          </div></section>
          <section className="offscreen-panel"><h2>推进世界时间</h2><p className="muted-copy">MCP 客户端 会提出场外变化，你在审核卡中选择要发生的结果。</p><div className="advance-form">
            <label>经过多久<input type="number" min={1} max={30} value={advanceTicks} onChange={(event) => setAdvanceTicks(Math.max(1, Math.min(30, Number(event.target.value) || 1)))} /></label>
            <label>单位<select value={world.clock?.tick ? world.clock.unit : advanceUnit} disabled={!!world.clock?.tick} onChange={(event) => setAdvanceUnit(event.target.value as typeof advanceUnit)}><option value="scene">幕</option><option value="day">天</option><option value="week">周</option><option value="month">月</option></select></label>
            <label>新的时间标记<input value={advanceLabel} onChange={(event) => setAdvanceLabel(event.target.value)} placeholder="例如：秋猎第二日" /></label>
            <button onClick={requestWorldAdvance}>复制推演指令</button>
          </div></section>
          {!!world.offscreenEvents?.length && <section className="offscreen-panel"><h2>最近发生的事</h2><div className="offscreen-history">{world.offscreenEvents.slice(-8).reverse().map((event) => <article key={event.id}><strong>{event.label} · {event.actor}</strong><span>{event.visibility === "gm_only" ? "GM 暗档" : "玩家已知"}</span><p>{event.description}</p>{!!event.causes.length && <small>依据：{event.causes.join("；")}</small>}</article>)}</div></section>}
        </div>}
        {view === "recap" && recap && <div className="recap-view">
          <header className="page-head compact"><div><span className="overline">STORY RECAP</span><h1>剧情回顾</h1><p>沿着当前世界线看变化，点开原始剧情核对发生过什么。</p></div></header>
          <section className="recap-now"><div><small>{recap.branch_name} · 当前场景</small><strong>{recap.current_scene || "尚未记录"}</strong></div><div><small>未解决的线索</small><p>{recap.open_threads.length ? recap.open_threads.join("；") : "暂无记录"}</p></div></section>
          <section className="recap-panel"><h2>最近几轮</h2>{recap.timeline.length ? <div className="recap-timeline">{recap.timeline.map((item) => <article key={item.checkpoint_id || item.session_id}>
            <div className="recap-date">{displayDate(item.created_at)}</div><div className="recap-event"><h3>{item.title}</h3><p>{item.summary || "本轮没有摘要"}</p>
              {!!item.entry_changes.added.length && <p><b>新增记忆：</b>{item.entry_changes.added.map((entry) => entry.title).join("、")}</p>}
              {!!item.entry_changes.changed.length && <p><b>更新记忆：</b>{item.entry_changes.changed.map((entry) => entry.title + (entry.hidden ? "（含 GM 暗档）" : "")).join("、")}</p>}
              {!!item.entry_changes.removed.length && <p><b>移除记忆：</b>{item.entry_changes.removed.map((entry) => entry.title).join("、")}</p>}
              {item.state_changes.map((change) => <p key={change.id}><b>{change.hidden ? "GM 暗档状态" : "状态变化"}：</b>{change.subject} · {change.field}，{change.from} → {change.to}</p>)}
              {item.offscreen_events.map((event) => <p key={event.id}><b>{event.hidden ? "GM 幕后" : "幕后变化"}：</b>{event.actor} · {event.description}</p>)}
              {item.session_id && <button onClick={() => { setSelectedSessionId(item.session_id!); setView("sessions"); }}>查看原始剧情 →</button>}
            </div></article>)}</div> : <p className="muted-copy">当前世界线还没有可回顾的剧情记录。</p>}</section>
          <section className="recap-panel"><h2>比较世界线</h2>{branches.length >= 2 ? <>
            <div className="compare-controls"><label>世界线 A<select value={leftBranchId} onChange={(event) => setCompareLeftId(event.target.value)}>{branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>世界线 B<select value={rightBranchId} onChange={(event) => setCompareRightId(event.target.value)}>{branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div>
            {comparison ? <div className="compare-result"><p>两线共有 {comparison.shared_session_count} 条原始剧情。{comparison.last_shared_session_id ? <>最后一条共同剧情：<button onClick={() => { setSelectedSessionId(comparison.last_shared_session_id!); setView("sessions"); }}>{library.sessions.find((item) => item.id === comparison.last_shared_session_id)?.title ?? "查看原文"}</button></> : "暂无共同的原始剧情。"}</p>
              <div className="compare-columns">{[comparison.left, comparison.right].map((side) => <article key={side.branch_id}><h3>{side.name}</h3><p>当前场景：{side.scene || "未记录"}</p><p>此后独有剧情：{side.unique_session_ids.length} 条</p>{side.unique_session_ids.slice(0, 5).map((id) => <button key={id} onClick={() => { setSelectedSessionId(id); setView("sessions"); }}>{library.sessions.find((item) => item.id === id)?.title ?? id} →</button>)}<p>新增记忆：{side.entry_changes.added.map((item) => item.title).join("、") || "无"}</p><p>更新记忆：{side.entry_changes.changed.map((item) => item.title).join("、") || "无"}</p><p>专属线索：{side.open_threads.join("；") || "无"}</p></article>)}</div>
              {!!comparison.state_differences.length && <div className="compare-differences"><h3>状态差异</h3>{comparison.state_differences.map((diff, index) => <p key={index}>{diff.hidden ? "【GM 暗档】" : ""}{diff.subject} · {diff.field}：{comparison.left.name}「{diff.left}」 / {comparison.right.name}「{diff.right}」</p>)}</div>}
              {!!comparison.agenda_differences.length && <div className="compare-differences"><h3>幕后目标差异</h3>{comparison.agenda_differences.map((diff, index) => <p key={index}>{diff.actor} · {diff.objective}：{comparison.left.name}「{diff.left}」 / {comparison.right.name}「{diff.right}」</p>)}</div>}
            </div> : <p className="muted-copy">请选择两条不同的世界线。</p>}
          </> : <p className="muted-copy">建立第二条世界线后，这里会显示分歧起点和各自的变化。</p>}</section>
        </div>}
        {view === "local" && <section className="branch-manager">
          <details className="pack-card"><summary>世界书健康检查 · {health?.issue_count ?? 0} 项提示</summary><p>只检查当前世界线，不自动改动数据。重名不一定是重复人物；自然语言矛盾仍需核对。</p>{health?.issues.map((issue, index) => <p key={`${issue.code}-${index}`}>{issue.message}</p>)}</details>
          <div className="section-title"><div><span className="overline">STORY BRANCHES</span><h2>世界线与存档点</h2></div><button onClick={undoTurn} disabled={!activeCheckpoint(world)?.parentId}>撤回上一轮</button></div>
          <p>每次确认剧情都会留下存档点。切换世界线会恢复该线的设定与当前状态；原始剧情仍保留在档案中。</p>
          <div className="branch-pills">{(world.branches ?? []).map((item) => <button key={item.id} className={item.id === world.activeBranchId ? "active" : ""} onClick={() => selectBranch(item.id)}>{item.name} · {item.checkpoints.length} 个存档点</button>)}{!world.branches?.length && <span>当前为主线；创建分支后开始记录存档点。</span>}</div>
          <div className="branch-create"><input value={newBranchName} onChange={(event) => setNewBranchName(event.target.value)} placeholder="给新世界线起名，例如：酒馆的另一种选择" /><button onClick={forkBranch}>从当前节点创建分支</button></div>
          {!!branch?.checkpoints.length && <div className="checkpoint-list">{[...branch.checkpoints].reverse().slice(0, 8).map((point) => <article key={point.id}><span><strong>{library.sessions.find((session) => session.id === point.sessionId)?.title ?? "世界线起点"}</strong><small>{displayDate(point.createdAt)} · {point.sessionIds.length} 条剧情</small></span><button onClick={() => forkFromCheckpoint(point.id)}>从这里分支</button></article>)}</div>}
          {!!world.mutationLog?.length && <details className="ledger-history"><summary>最近写入审计（{world.mutationLog.length}）</summary><div>{world.mutationLog.slice(-8).reverse().map((event) => <p key={event.mutationId}><strong>{event.kind === "rename" ? "正式改名" : "剧情写入"}</strong> · {event.mutationId} · 版本 {event.baseRevision} → {event.resultRevision} · 实体 {event.changesApplied.length} 项 · 状态 {event.statesApplied.length} 项 <small>{displayDate(event.createdAt)}</small></p>)}</div></details>}
        </section>}
      </section>
      {worldPanel && <>
        <button className="world-modal-backdrop" aria-label="关闭世界管理" onClick={() => setWorldPanel(false)} />
        <section className="world-modal" role="dialog" aria-modal="true" aria-labelledby="world-modal-title">
          <header><div><span className="overline">WORLD LIBRARY</span><h2 id="world-modal-title">切换世界</h2><p>每个世界的剧情、记忆和续玩包完全独立，但统一同步到你的私有本地。</p></div><button onClick={() => setWorldPanel(false)} aria-label="关闭">×</button></header>
          <div className="world-modal-list">{library.worlds.map((item) => {
            const sessionCount = library.sessions.filter((session) => session.worldId === item.id).length;
            return <div key={item.id} className={`world-modal-row ${item.id === world.id ? "active" : ""}`}><button className="world-open" onClick={() => switchWorld(item.id)}><span className="world-tile">{item.name[0]}</span><span><strong>{item.name}</strong><small>{item.genre}</small><em>{item.entries.length} 项记忆 · {sessionCount} 条剧情</em></span><b>{item.id === world.id ? "当前" : "打开"}</b></button><button className="world-delete" aria-label={`删除世界：${item.name}（${item.genre}，${item.entries.length} 项记忆，${sessionCount} 条剧情）`} onClick={() => void deleteWorld(item.id)} disabled={!hydrated || deleteBusyRef.current}>删除</button></div>;
          })}</div>
          <div className="create-world-box"><label><span>建立一个全新的世界</span><input value={newWorldName} onChange={(event) => setNewWorldName(event.target.value)} onKeyDown={(event) => event.key === "Enter" && createWorld()} placeholder="例如：群星边境、第二人生……" /></label><button onClick={createWorld} disabled={!newWorldName.trim()}>创建世界</button></div>
          <footer><span><i className="status-dot" />所有世界自动同步到私有本地</span><button onClick={() => void deleteWorld(world.id)} disabled={!hydrated || deleteBusyRef.current}>删除当前世界</button></footer>
        </section>
      </>}
      {toast && <div className="toast" role="status"><span className="status-dot" />{toast}</div>}
    </main>
  );
}
