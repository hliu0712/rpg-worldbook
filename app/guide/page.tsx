import type { Metadata } from "next";
import { GUIDE_SECTIONS } from "../../lib/usage-guide";
import { APP_RELEASE } from "../../lib/version";


export const metadata: Metadata = { title: "使用指南 · Worldbook", description: "Worldbook RPG 世界书的审核、续玩、幕后推进与分支操作指南。" };

export default function GuidePage() {
  return <main className="guide-shell">
    <header className="guide-header"><a className="guide-back" href="/">← 返回世界书</a><span className="guide-brand"><img src="/favicon.svg" alt="" width="28" height="28" />Worldbook <small>{APP_RELEASE}</small></span></header>
    <div className="guide-layout">
      <nav className="guide-index" aria-label="指南目录"><strong>使用指南</strong>{GUIDE_SECTIONS.map((section) => <a key={section.id} href={`#${section.id}`}>{section.title}</a>)}</nav>
      <article className="guide-content">
        <header><p className="guide-kicker">世界书 / 操作手册</p><h1>每一段冒险，都有来路。</h1><p>网站负责查看与管理存档；连接Worldbook的 Chat 会在接档时恢复每个世界的存档方式；智能模式按事件结果或关键状态变化保存，未完成事件保留可恢复草稿，手动模式仅在你要求时保存。需要核对的冲突会说明原因；手动审核、章节调整与幕后推进按对应确认流程处理。</p></header>
        {GUIDE_SECTIONS.map((section, index) => <section id={section.id} className="guide-section" key={section.id}>
          <div className="guide-number">{String(index + 1).padStart(2, "0")}</div>
          <div><h2>{section.title}</h2><p className="guide-when">{section.when}</p><ol>{section.steps.map((step) => <li key={step}>{step}</li>)}</ol><div className="guide-example"><strong>可以直接对 Chat 说</strong><p>“{section.example}”</p></div><p className="guide-caution">注意：{section.caution}</p></div>
        </section>)}
        <footer className="guide-footer">需要补查原文时，请让 Chat 按条目 ID 或剧情 session_id 单独读取；不要把整个世界书复制进每一轮对话。</footer>
      </article>
    </div>
  </main>;
}
