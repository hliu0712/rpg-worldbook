import { APP_RELEASE, APP_VERSION } from "../lib/version";
import { WIDGET_TOOL_CALL_SCRIPT } from "./widget-tool-call";

export const REVIEW_WIDGET_URI = `ui://worldbook/story-review-v${APP_VERSION.split(".")[1]}.html`;

export const REVIEW_WIDGET_HTML = String.raw`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <style>
    :root { color-scheme:light dark; --paper:#ffffff; --ink:#25483b; --muted:#60756a; --line:#dcebe2; --moss:#287e61; --soft:#f5f7fa; --warn:#a35b17; --warning-bg:#fff8ed; --warning-line:#efd7b5; --selected:#e6f7ed; --success:#207c67; }
    * { box-sizing:border-box; }
    [hidden] { display:none!important; }
    body { margin:0; padding:8px; background:transparent; color:var(--ink); font:16px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC","Noto Sans SC",sans-serif; -webkit-font-smoothing:antialiased; }
    .card { overflow:hidden; border:1px solid var(--line); border-radius:14px; background:var(--paper); }
    header { padding:22px 24px 18px; }
    .brand-row { display:flex; justify-content:space-between; align-items:center; gap:12px; margin-bottom:18px; }
    .eyebrow { display:flex; align-items:center; gap:8px; color:var(--muted); font-size:12px; font-weight:550; }
    .brand-mark { display:grid; place-items:center; width:26px; height:26px; border-radius:7px; background:var(--moss); color:var(--paper); font-size:14px; }
    .review-state { padding:3px 8px; border:1px solid var(--line); border-radius:5px; color:var(--muted); font-size:12px; }
    h1 { margin:0 0 8px; font-size:22px; line-height:1.45; letter-spacing:-.025em; font-weight:650; overflow-wrap:anywhere; }
    .summary { margin:0; color:var(--muted); font-size:14px; }
    .context-panel { margin:0 24px 16px; border:1px solid var(--line); border-radius:8px; background:var(--soft); }
    .context-panel>summary { padding:10px 12px; color:var(--muted); font-size:14px; cursor:pointer; list-style-position:inside; }
    .scene { display:grid; grid-template-columns:1fr 1fr; gap:16px; padding:0 14px 14px; }
    .scene b,.scene span { display:block; }
    .scene b { margin-bottom:5px; color:var(--ink); font-size:14px; font-weight:550; }
    .scene span { color:var(--muted); font-size:14px; overflow-wrap:anywhere; }
    .impact { display:flex; flex-wrap:wrap; gap:8px; padding:0 24px 18px; }
    .impact-chip { padding:4px 9px; border-radius:5px; color:var(--muted); background:var(--soft); font-size:12px; }
    .impact-chip.attention { color:var(--warn); background:var(--warning-bg); }
    #changes { display:flex; flex-direction:column; gap:18px; padding:18px 24px; border-top:1px solid var(--line); }
    .group-title { margin:0 0 10px; color:var(--warn); font-size:14px; font-weight:600; }
    .group-list { display:flex; flex-direction:column; gap:10px; }
    details.safe-group { border:1px solid var(--line); border-radius:8px; }
    details.safe-group>summary { padding:12px 14px; color:var(--ink); font-size:14px; font-weight:550; cursor:pointer; list-style-position:inside; }
    details.safe-group>.group-list { padding:0 10px 10px; }
    .change { display:grid; grid-template-columns:20px minmax(0,1fr); gap:10px; padding:16px; border:1px solid var(--line); border-radius:8px; background:var(--paper); }
    .change.conflict,.change.attention:not(.conflict) { border-color:var(--warning-line); }
    input[type="checkbox"] { width:18px; height:18px; margin:3px 0 0; accent-color:var(--moss); cursor:pointer; }
    .top { display:flex; flex-wrap:wrap; align-items:center; gap:5px 10px; }
    .action { color:var(--moss); font-size:12px; font-weight:600; }
    .change.conflict .action { color:var(--warn); }
    .confidence { color:var(--muted); font-size:12px; }
    h2 { margin:5px 0 8px; font-size:16px; font-weight:600; overflow-wrap:anywhere; }
    p { margin:0; overflow-wrap:anywhere; }
    .facts { color:var(--ink); font-size:16px; line-height:1.75; }
    .detail-disclosure { margin-top:12px; }
    .detail-disclosure>summary { color:var(--muted); font-size:12px; cursor:pointer; list-style-position:inside; }
    .evidence { margin-top:10px; color:var(--muted); font-size:14px; }
    .reason { margin-top:8px; color:var(--muted); font-size:14px; }
    .audit-note { margin-top:10px; padding:9px 11px; border-radius:6px; color:var(--success); background:color-mix(in srgb,var(--success) 9%,transparent); font-size:14px; }
    .audit-note.changed { color:var(--warn); background:var(--warning-bg); }
    .attention-note { margin-top:10px; padding:9px 11px; border-radius:6px; color:var(--warn); background:var(--warning-bg); font-size:14px; }
    .edit-toggle { margin-top:10px; padding:6px 9px; border:1px solid var(--line); color:var(--muted); background:transparent; font-size:14px; font-weight:400; }
    .controls { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:9px; margin-top:12px; }
    .access-controls { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:9px; margin:6px 0 12px; }
    .control { display:flex; flex-direction:column; gap:5px; color:var(--muted); font-size:14px; }
    select { min-width:0; width:100%; padding:8px; border:1px solid var(--line); border-radius:6px; color:var(--ink); background:var(--paper); font-family:inherit; font-size:14px; line-height:1.4; }
    .access-controls input { min-width:0; width:100%; padding:8px; border:1px solid var(--line); border-radius:6px; color:var(--ink); background:var(--paper); font:inherit; }
    .warnings { margin:0 24px 18px; padding:13px 15px; border:1px solid var(--warning-line); border-radius:8px; background:var(--warning-bg); color:var(--warn); font-size:14px; }
    .warnings p { margin:7px 0; }
    .warnings label { display:flex; align-items:flex-start; gap:9px; padding:7px 0 0; }
    .review-details>summary { padding:16px 24px; cursor:pointer; font-size:14px; font-weight:600; border-top:1px solid var(--line); }
    .review-details>.summary { margin:0; padding:0 24px 16px; }
    .approval { padding:16px 24px; border-top:1px solid var(--line); font-size:14px; line-height:1.7; }
    .approval label { display:flex; align-items:flex-start; gap:10px; cursor:pointer; }
    .approval input { flex:none; width:18px; height:18px; margin-top:3px; }
    footer { display:flex; align-items:center; justify-content:space-between; gap:16px; padding:18px 24px; border-top:1px solid var(--line); background:var(--paper); }
    .footer-copy { min-width:0; }
    #selection-count { display:block; margin-bottom:4px; font-size:14px; font-weight:600; }
    #status { display:block; color:var(--muted); font-size:12px; }
    button { flex:none; padding:11px 16px; border:1px solid transparent; border-radius:8px; color:#fff; background:#287e61; font:600 14px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif; cursor:pointer; }
    button:hover:not(:disabled) { filter:brightness(.96); }
    button:disabled { opacity:.45; cursor:not-allowed; }
    button:focus-visible,summary:focus-visible,input:focus-visible,select:focus-visible { outline:3px solid #aac3a2; outline-offset:3px; }
    .error { color:var(--warn)!important; }
    .success { color:var(--success)!important; }
    .card[data-complete="true"] .review-state { color:var(--success); }
    @media (prefers-color-scheme:dark) {
      :root { --paper:#202329; --ink:#edf0f5; --muted:#a6afbd; --line:#3a414c; --moss:#94b5ff; --soft:#292e37; --warn:#f0bc78; --warning-bg:#362c21; --warning-line:#69543a; --selected:#283853; --success:#89d7bd; }
      .brand-mark { background:#287e61; color:#fff; }
    }
    @media (max-width:520px) { body{padding:4px}header{padding:18px 16px 14px}.context-panel{margin:0 16px 14px}.impact{padding:0 16px 16px}.warnings{margin:0 16px 16px}#changes{padding:16px}.scene,.controls,.access-controls{grid-template-columns:1fr}.change{padding:13px;gap:9px}footer{padding:16px;align-items:stretch;flex-direction:column;gap:12px}#commit{width:100%;min-height:44px}h1{font-size:20px}.top{align-items:flex-start;flex-direction:column}.brand-row{margin-bottom:14px} }
  </style>
</head>
<body>
  <main class="card">
    <header><div class="brand-row"><span class="eyebrow"><span class="brand-mark">m</span><span id="card-label">Worldbook / 存档 ${APP_RELEASE}</span></span><span class="review-state" id="review-state">加载中</span></div><h1 id="title">正在读取存档结果…</h1></header>
    <details class="review-details" hidden><summary>展开审核内容（含剧情与 GM 暗档）</summary><p id="summary" class="summary"></p>
    <details class="context-panel"><summary>场景与未解决线索</summary><section class="scene"><div><b>当前场景</b><span id="scene">—</span></div><div><b>未解决线索</b><span id="threads">—</span></div></section></details>
    <details id="chapter-panel" class="context-panel" hidden><summary>章节指导变更（仅 GM，规划尚未发生）</summary><section class="scene"><span id="chapter-text"></span><label><input id="chapter-approval" type="checkbox">本次一并保存章节指导</label></section></details>
    <section id="impact" class="impact"></section>
    <section id="warnings" class="warnings" hidden></section>
    <section id="changes"></section></details>
    <section id="approval" class="approval" hidden></section>
    <footer><div class="footer-copy"><strong id="selection-count">等待工具返回</strong><span id="status" role="status" aria-live="polite">无需点击确认；收到结果后会显示实际存档状态。</span></div><button id="commit" hidden disabled>确认写入</button></footer>
  </main>
  <script>
    (function () {
      ${WIDGET_TOOL_CALL_SCRIPT}
      var state = { mode:"loading", review:null, commitPayload:null, selected:new Set(), warningsRead:false, pending:new Map(), nextId:1, busy:false, complete:false, attempt:null };
      var title = document.getElementById("title");
      var summary = document.getElementById("summary");
      var scene = document.getElementById("scene");
      var threads = document.getElementById("threads");
      var impact = document.getElementById("impact");
      var changes = document.getElementById("changes");
      var warnings = document.getElementById("warnings");
      var approval = document.getElementById("approval");
      var status = document.getElementById("status");
      var commit = document.getElementById("commit");

      function setText(node, value) { node.textContent = value == null || value === "" ? "—" : String(value); }
      function actionName(value) { return value === "new" ? "新增" : value === "update" ? "更新" : "冲突"; }
      function confidenceName(value) { return value === "high" ? "高可信" : value === "medium" ? "需复核" : "低可信"; }
      function tierName(value) { return value === "auto" ? "自动分级" : value === "high" ? "高 · 必读" : value === "low" ? "低 · 检索时读" : "中 · 场景相关时读"; }
      function memoryKindName(value) { return value === "state" ? "当前状态" : value === "event" ? "历史事件" : "固定设定"; }
      function certaintyName(value) { return value === "claim" ? "角色声称" : value === "inference" ? "推测" : value === "disputed" ? "争议" : "已确认"; }
      function commitChange(base, reviewed) {
        // The host validates tool arguments before they reach the server. Only
        // submit input fields, never the review card's display-only audit data.
        var allowed = ["target_id","aliases","conflict_kind","action","type","title","subtitle","facts","evidence","confidence","target_title","tier","memory_kind","certainty","visibility","classification_reason","known_by","applies_to","tags","related_entity_ids","read_conditions"];
        var clean = {};
        allowed.forEach(function (key) { if (base[key] !== undefined) clean[key] = base[key]; });
        clean.tier = reviewed.tier;
        clean.memory_kind = reviewed.memory_kind;
        clean.certainty = reviewed.certainty;
        clean.visibility = reviewed.visibility;
        clean.known_by = reviewed.known_by;
        clean.classification_reason = reviewed.classification_overridden ? (base.classification_reason || "") + " 用户在审核卡中调整了分类。" : base.classification_reason;
        if (base.state_changes) clean.state_changes = base.state_changes.map(function (state) {
          var result = {};
          ["subject_id","subject","field","from","to","evidence"].forEach(function (key) { if (state[key] !== undefined) result[key] = state[key]; });
          return result;
        });
        return clean;
      }
      function makeSelect(item, property, labelText, values, onChange) {
        var wrapper = document.createElement("label"); wrapper.className = "control";
        var caption = document.createElement("span"); setText(caption, labelText);
        var select = document.createElement("select");
        values.forEach(function (option) {
          var node = document.createElement("option"); node.value = option[0]; setText(node, option[1]); select.append(node);
        });
        select.value = item[property];
        select.addEventListener("change", function () { item[property] = select.value; item.classification_overridden = true; onChange(); });
        wrapper.append(caption, select);
        return wrapper;
      }
      function canCommit() { var chapterApproval=document.getElementById("chapter-approval"); return state.mode !== "automatic" && !!state.review && !state.busy && !state.complete && (state.selected.size > 0 || (state.review.story_context_changed === undefined ? state.review.context_changed : state.review.story_context_changed) || (state.review.chapter_guidance && chapterApproval && chapterApproval.checked)) && (!(state.review.warnings || []).length || state.warningsRead); }
      function updateSelection() {
        setText(document.getElementById("selection-count"), "已选择 " + state.selected.size + " / " + (state.review.changes || []).length + " 项变化");
        commit.disabled = !canCommit();
      }
      function render() {
        var review = state.review;
        if (!review) return;
        document.querySelector(".review-details").hidden = false;
        commit.hidden = !state.commitPayload;
        setText(document.getElementById("card-label"), "Worldbook / 存档审核 ${APP_RELEASE}");
        setText(document.getElementById("review-state"), "待确认");
        setText(status, "系统已复核分类；提交时会再次校验，冲突项默认不选。");
        status.className = "";
        setText(title, review.world_name + " · 剧情存档");
        setText(summary, review.session_summary);
        setText(scene, review.current_scene);
        var chapterPanel=document.getElementById("chapter-panel"), chapterApproval=document.getElementById("chapter-approval");
        chapterPanel.hidden=!review.chapter_guidance;
        chapterApproval.checked=!!review.chapter_guidance;
        if(review.chapter_guidance) {
          var chapter=review.chapter_guidance;
          setText(document.getElementById("chapter-text"), "标题："+chapter.title+"；核心冲突："+chapter.conflict+"；节奏："+chapter.pacing+"；伏笔候选："+(chapter.foreshadowing||[]).join("；")+"；NPC计划引用："+(chapter.agenda_ids||[]).join("、")+"；线索引用："+(chapter.thread_refs||[]).join("；")+"；条件："+JSON.stringify(chapter.read_conditions||{})+"；修改原因："+chapter.reason+"；设计依据："+chapter.evidence+"；基于版本："+chapter.expected_version);
        }
        setText(threads, ((review.open_threads || []).join("；") || "暂无") + ((review.thread_notes || []).length ? "；线索标注：" + review.thread_notes.map(function(note){return note.text + "（" + (note.visibility === "gm_only" ? "仅 GM" : "公开") + "；标签：" + (note.tags || []).join("、") + (note.due_tick !== undefined ? "；期限：第 " + note.due_tick + " " + note.due_unit : "") + "；证据：" + note.evidence + "）"}).join("；") : ""));
        impact.replaceChildren();
        var impactData = review.impact || {};
        [
          ["新增 " + (impactData.new_count || 0), false],
          ["更新 " + (impactData.update_count || 0), false],
          ["状态变化 " + (impactData.state_change_count || 0), false],
          ["需要核对 " + (impactData.attention_count || 0), (impactData.attention_count || 0) > 0]
        ].forEach(function (entry) {
          var chip = document.createElement("span"); chip.className = "impact-chip" + (entry[1] ? " attention" : ""); setText(chip, entry[0]); impact.append(chip);
        });
        warnings.replaceChildren();
        approval.replaceChildren();
        warnings.hidden = !(review.warnings || []).length;
        approval.hidden = warnings.hidden;
        if (!warnings.hidden) {
          var lead = document.createElement("strong"); setText(lead, "需要核对的地方"); warnings.append(lead);
          review.warnings.forEach(function (warning) {
            var item = document.createElement("p"); setText(item, warning.message + (warning.evidence ? " 原证据：" + warning.evidence : "")); warnings.append(item);
          });
          var warningLabel = document.createElement("label");
          var confirm = document.createElement("input"); confirm.type = "checkbox"; confirm.checked = state.warningsRead;
          confirm.addEventListener("change", function () { state.warningsRead = confirm.checked; commit.disabled = !canCommit(); });
          var caption = document.createElement("span"); setText(caption, "本次有 " + review.warnings.length + " 项校验提示。我确认按当前勾选内容提交（可展开查看提示）。");
          warningLabel.append(confirm, caption); approval.append(warningLabel);
        }
        changes.replaceChildren();
        function renderChange(item, index) {
          var card = document.createElement("article"); card.className = "change " + (item.review_level === "attention" ? "attention" : "safe") + (item.action === "conflict" ? " conflict" : "");
          var input = document.createElement("input");
          input.type = "checkbox";
          input.setAttribute("aria-label", "选择" + item.title);
          input.checked = state.selected.has(index);
          input.addEventListener("change", function () {
            if (input.checked) state.selected.add(index); else state.selected.delete(index);
            updateSelection();
          });
          var copy = document.createElement("div");
          var top = document.createElement("div"); top.className = "top";
          var action = document.createElement("span"); action.className = "action"; setText(action, actionName(item.action) + " · " + item.type);
          var confidence = document.createElement("span"); confidence.className = "confidence";
          function updateClassification() { setText(confidence, confidenceName(item.confidence) + " · " + tierName(item.tier) + " · " + memoryKindName(item.memory_kind) + " · " + certaintyName(item.certainty) + (item.visibility === "gm_only" ? " · GM暗档" : "")); }
          updateClassification();
          top.append(action, confidence);
          var heading = document.createElement("h2"); setText(heading, item.title);
          var accessControls = document.createElement("div"); accessControls.className = "access-controls";
          accessControls.append(makeSelect(item, "visibility", "玩家是否知情", [["public","玩家已知"],["gm_only","GM 暗档 · 玩家未知"]], updateClassification));
          var knowers = document.createElement("label"); knowers.className = "control";
          var knowersTitle = document.createElement("span"); setText(knowersTitle, "实际知情的角色");
          var knowersInput = document.createElement("input"); knowersInput.value = (item.known_by || []).join("，"); knowersInput.placeholder = "逗号分隔；无人知情可留空";
          knowersInput.addEventListener("change", function () { item.known_by = knowersInput.value.split(/[,，]/).map(function (name) { return name.trim(); }).filter(Boolean); });
          knowers.append(knowersTitle, knowersInput); accessControls.append(knowers);
          var facts = document.createElement("p"); facts.className = "facts"; setText(facts, (item.facts || []).join("；"));
          var tags = document.createElement("p"); tags.className = "evidence"; setText(tags, "关联标签：" + ((item.tags || []).join(" · ") || "暂无"));
          var evidence = document.createElement("p"); evidence.className = "evidence"; setText(evidence, "原文证据：" + (item.evidence || "未提供"));
          var reason = document.createElement("p"); reason.className = "reason";
          function updateReason() { setText(reason, item.classification_overridden ? "你已手动调整分类。原自动判断：" + item.classification_reason : "自动判断：" + item.classification_reason); }
          updateReason();
          var audit = document.createElement("p"); audit.className = "audit-note" + (item.classification_audit && item.classification_audit.changed ? " changed" : "");
          if (item.classification_audit) setText(audit, item.classification_audit.requested === "auto" ? "自动分级为“" + tierName(item.classification_audit.applied) + "”。" + item.classification_audit.reason : item.classification_audit.changed ? "系统复核：已从“" + tierName(item.classification_audit.requested) + "”调整为“" + tierName(item.classification_audit.applied) + "”。" + item.classification_audit.reason : "系统复核：" + item.classification_audit.reason);
          var attentionNote = document.createElement("p"); attentionNote.className = "attention-note";
          setText(attentionNote, (item.attention_reasons || []).length ? "请核对：" + item.attention_reasons.join("；") : "");
          var stateLine = document.createElement("p"); stateLine.className = "evidence";
          setText(stateLine, (item.state_changes || []).map(function (change) { return change.subject + "的" + change.field + "：" + (change.from || "未记录") + " → " + change.to; }).join("；") || "");
          var controls = document.createElement("div"); controls.className = "controls";
          controls.hidden = true;
          function classificationChanged() { updateClassification(); updateReason(); }
          controls.append(
            makeSelect(item, "tier", "重要性", [["auto","自动 · 提交时重新分级"],["high","高 · 必读"],["medium","中 · 场景相关"],["low","低 · 检索时读"]], classificationChanged),
            makeSelect(item, "memory_kind", "记忆性质", [["fixed","固定设定"],["state","当前状态"],["event","历史事件"]], classificationChanged),
            makeSelect(item, "certainty", "确定程度", [["confirmed","已确认"],["claim","角色声称"],["inference","推测"],["disputed","争议"]], classificationChanged)
          );
          var editToggle = document.createElement("button"); editToggle.type = "button"; editToggle.className = "edit-toggle"; setText(editToggle, "调整分类");
          editToggle.addEventListener("click", function () { controls.hidden = !controls.hidden; setText(editToggle, controls.hidden ? "调整分类" : "收起分类设置"); });
          var detail = document.createElement("details"); detail.className = "detail-disclosure";
          var detailTitle = document.createElement("summary"); setText(detailTitle, "原文证据与分类依据");
          detail.append(detailTitle, evidence, reason);
          if (item.read_conditions) {
            var conditions = document.createElement("p"); conditions.className = "evidence";
            setText(conditions, "组合读取条件（不改变事实或知情授权）：" + JSON.stringify(item.read_conditions)); detail.append(conditions);
          }
          if (item.classification_audit) detail.append(audit);
          detail.append(editToggle, controls);
          copy.append(top, heading, accessControls, facts, tags);
          if ((item.attention_reasons || []).length) copy.append(attentionNote);
          copy.append(detail);
          if ((item.state_changes || []).length) copy.append(stateLine);
          card.append(input, copy);
          return card;
        }
        var allChanges = review.changes || [];
        var attentionItems = allChanges.map(function (item, index) { return { item:item, index:index }; }).filter(function (entry) { return entry.item.review_level === "attention"; });
        var safeItems = allChanges.map(function (item, index) { return { item:item, index:index }; }).filter(function (entry) { return entry.item.review_level !== "attention"; });
        if (attentionItems.length) {
          var attentionGroup = document.createElement("section");
          var attentionTitle = document.createElement("p"); attentionTitle.className = "group-title"; setText(attentionTitle, "需要你核对 · " + attentionItems.length + " 项");
          var attentionList = document.createElement("div"); attentionList.className = "group-list";
          attentionItems.forEach(function (entry) { attentionList.append(renderChange(entry.item, entry.index)); });
          attentionGroup.append(attentionTitle, attentionList); changes.append(attentionGroup);
        }
        if (safeItems.length) {
          var safeGroup = document.createElement("details"); safeGroup.className = "safe-group";
          var safeSummary = document.createElement("summary"); setText(safeSummary, "常规变化 · " + safeItems.length + " 项，展开查看");
          var safeList = document.createElement("div"); safeList.className = "group-list";
          safeItems.forEach(function (entry) { safeList.append(renderChange(entry.item, entry.index)); });
          safeGroup.append(safeSummary, safeList); changes.append(safeGroup);
        }
        updateSelection();
      }

      function renderSaveStatus(output) {
        state.mode = "automatic"; state.review = null; state.commitPayload = null;
        state.selected = new Set(); state.warningsRead = false;
        document.querySelector(".review-details").hidden = true;
        approval.hidden = true; commit.hidden = true; commit.disabled = true;
        changes.replaceChildren(); warnings.replaceChildren(); impact.replaceChildren();
        var saved = ["saved","already_saved"].includes(output.status) && output.verified === true && output.success !== false;
        var labels = {
          ready_to_save:["准备完成","已准备自动存档","准备完成，尚未写入。Chat 按返回指令继续自动保存，无需在这里点击确认；以最终保存回执为准。"],
          no_changes:["已跳过","本轮无需新增存档","没有新的可写事实或上下文变化，未新增记录。"],
          needs_review:["未写入","本批存档需要核对","自动检查未通过，本批没有写入。由 Chat 核对原因；只有你要求手动审核时才展示确认按钮。"],
          snapshot_changed:["需重新接档","当前存档版本已变化","本批没有写入。Chat 需要读取最新存档后核对，不能覆盖较新的进度。"],
          commit_status_required:["待核对","正在交接存档核对","提交编号已有记录，需要核对原提交；不要重复写入。请查看 Chat 后续的核对回执。"],
          id_conflict:["未写入","提交编号与内容不一致","没有再次写入，需要核对原提交。"],
          recorded_elsewhere:["历史记录","该记录不在当前世界线","记录曾保存，但已回退或位于另一条世界线；不能当作当前进度重新写入。"],
          not_found:["未写入","目标世界不可用","请重新选择存在的世界后接档。"],
          world_missing:["无法核对","目标世界已不存在","没有可确认的当前存档。"],
          error:["未确认","存档结果尚未确认","工具返回错误；请让 Chat 核对结果，不要重复提交。"]
        };
        var text = saved ? ["已存档","已自动保存并校验",output.status === "already_saved" ? "这一轮此前已保存，没有产生重复记录。" : "剧情已写入并通过读回校验，无需手动确认。"]
          : Object.prototype.hasOwnProperty.call(labels, output.status) ? labels[output.status] : ["未确认","存档结果尚未确认","没有收到可验证的保存回执。请查看 Chat 后续结果，不要把这张卡当作已保存。"];
        state.complete = saved;
        document.querySelector(".card").setAttribute("data-complete", String(saved));
        setText(document.getElementById("card-label"), "Worldbook / 存档状态 ${APP_RELEASE}");
        setText(document.getElementById("review-state"), text[0]);
        setText(title, text[1]); setText(document.getElementById("selection-count"), text[0]);
        setText(status, text[2]); status.className = saved ? "success" : ["ready_to_save","no_changes","commit_status_required"].includes(output.status) ? "" : "error";
      }

      function acceptResult(result) {
        if (!result) return;
        var output = result.structuredContent || result;
        if (output.structuredContent) output = output.structuredContent;
        if (!output.review && !output.status && Array.isArray(output.content)) {
          output.content.some(function (item) {
            if (item.type !== "text") return false;
            try { var parsed = JSON.parse(item.text); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) { output = parsed.structuredContent || parsed; return true; } } catch (_) {}
            return false;
          });
        }
        var meta = result._meta || {};
        if (state.busy || state.attempt || state.complete) return;
        if (result.isError || !output.review) { renderSaveStatus(result.isError ? {status:"error"} : output); return; }
        state.mode = "manual";
        if (output.review) state.review = output.review;
        if (output.commit_payload) state.commitPayload = output.commit_payload;
        if (!state.commitPayload && meta.commit_payload) state.commitPayload = meta.commit_payload;
        if (state.review) {
          state.selected = new Set();
          state.warningsRead = false;
          (state.review.changes || []).forEach(function (item, index) { if (item.action !== "conflict") state.selected.add(index); });
          render();
        }
      }

      function bridgeRequest(method, params) {
        return requestWidgetBridge(state, method, params);
      }

      window.addEventListener("message", function (event) {
        receiveWidgetMessage(state, event, acceptResult);
      });

      document.getElementById("chapter-approval").addEventListener("change",updateSelection);
      commit.addEventListener("click", async function () {
        if (state.busy || state.complete) return;
        if (!state.commitPayload || !state.review) { status.className = "error"; setText(status, "缺少写入参数，请让 MCP 客户端 重新整理一次。"); return; }
        var selectedChanges = (state.commitPayload.changes || []).map(function (base, index) {
          if (!state.selected.has(index)) return null;
          var reviewed = state.review.changes[index];
          return commitChange(base, reviewed);
        }).filter(Boolean);
        var payload = state.commitPayload;
        var args = {
          mutation_id:payload.mutation_id, expected_revision:payload.expected_revision,
          base_checkpoint_id:payload.base_checkpoint_id, world_id:payload.world_id,
          source_name:payload.source_name, raw_text:payload.raw_text,
          session_title:payload.session_title, session_summary:payload.session_summary,
          current_scene:payload.current_scene, open_threads:payload.open_threads,
          branch_id:payload.branch_id, changes:selectedChanges,
          thread_notes:payload.thread_notes, unselected_change_count:(payload.changes || []).length - selectedChanges.length
        };
        if(payload.chapter_guidance && document.getElementById("chapter-approval").checked) args.chapter_guidance=payload.chapter_guidance;
        if (!state.attempt) state.attempt = JSON.parse(JSON.stringify(args));
        args = state.attempt;
        state.busy = true;
        changes.querySelectorAll("input,select,button").forEach(function (node) { node.disabled = true; });
        warnings.querySelectorAll("input").forEach(function (node) { node.disabled = true; });
        commit.disabled = true; status.className = ""; setText(commit, "正在写入…"); setText(status, "正在保存并校验，请稍候。");
        try {
          var result = await callWidgetTool("commit_story_update", args, bridgeRequest);
          if (result && result.isError) throw new Error((result.content && result.content[0] && result.content[0].text) || "写入失败");
          var output = result && (result.structuredContent || result);
          if (!output || output.verified !== true) throw new Error("服务端没有返回读回校验结果，请先检查世界书再重试");
          status.className = "success";
          state.complete = true; state.busy = false;
          document.querySelector(".card").setAttribute("data-complete", "true");
          setText(document.getElementById("review-state"), "已存档");
          setText(status, output.already_committed ? "这一轮此前已经写入，没有产生重复记录。" : "已写入并校验 " + selectedChanges.length + " 项记忆。网站会自动同步。");
          setText(commit, "写入完成");
          if (output.handoff) bridgeRequest("ui/update-model-context", { content:[{type:"text",text:"Worldbook已验证的写入交接（GM）：" + JSON.stringify(output.handoff)}] }).catch(function () { /* Saving succeeded; an unsupported host must never turn this into a write retry. */ });
        } catch (error) {
          state.busy = true;
          setText(status, "提交结果暂未确认，正在只读核对存档…");
          try {
            var checkArgs = {world_id:args.world_id,mutation_id:args.mutation_id,kind:"story"};
            var checked = await callWidgetTool("inspect_commit_status", checkArgs, bridgeRequest);
            var receipt = checked && !checked.isError && checked.structuredContent;
            if (receipt && ["committed_current","recorded_elsewhere","world_missing"].includes(receipt.status)) {
              state.complete = true; state.busy = false; commit.disabled = true;
              status.className = receipt.status === "committed_current" ? "success" : "error";
              setText(status, receipt.status === "committed_current" ? "已查到本轮存档，无需再次提交。继续前请读取最新世界书。" : receipt.message);
              setText(commit, receipt.status === "committed_current" ? "已查到存档" : "旧卡已停用");
              return;
            }
          } catch (_) { /* A failed check is not evidence that the write failed. */ }
          state.busy = false;
          status.className = "error"; setText(status, error && error.message ? error.message : "写入失败，请重试");
          setText(commit, "重试相同内容"); setText(status, (error && error.message ? error.message : "提交结果未确认") + "；首次提交内容已锁定，可重试同一内容。需修改时请重新核对存档后出卡。"); updateSelection();
        }
      });

      bridgeRequest("ui/initialize", { appInfo:{ name:"Worldbook审核卡", version:"${APP_VERSION}" }, appCapabilities:{}, protocolVersion:"2026-01-26" })
        .then(function () { window.parent.postMessage({ jsonrpc:"2.0", method:"ui/notifications/initialized" }, "*"); })
        .catch(function () { if (state.mode !== "loading") return; renderSaveStatus({status:"error"}); setText(status, "无法连接 MCP 客户端 宿主，请重新打开存档组件；保存结果仍未确认。"); });
    })();
  </script>
</body>
</html>`;
