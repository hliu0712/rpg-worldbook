"use client";

import { GUIDE_SECTIONS } from "../../lib/usage-guide";
import { GUIDE_SECTIONS_EN } from "./english";
import { APP_RELEASE } from "../../lib/version";
import { BRAND_NAME } from "../../lib/brand";
import { LanguageSwitch, useLanguage } from "../language";

const guideCopy = {
  zh: {
    back: "← 返回世界书",
    title: "使用指南",
    heading: "每一段冒险，都有来路。",
    intro: "网页用于查看和管理存档。连接 Memento 的 MCP 客户端接档时会恢复该世界的存档方式。智能模式在事件结果或关键状态变化时保存，手动模式由玩家发起。章节设计和幕后推进可以先预览，再确认。",
    example: "可以直接对 MCP 客户端说",
    footer: "需要核对原文时，按条目 ID 或剧情 session_id 单独读取。",
  },
  en: {
    back: "← Back to worldbook",
    title: "User guide",
    heading: "Pick up where the adventure left off.",
    intro: "Use the web app to manage saves. When your MCP client resumes a world, Memento restores its save policy. Smart mode saves event outcomes and major changes. Manual mode saves on request. Review chapter plans and offscreen outcomes before committing them.",
    example: "Say this to your MCP client",
    footer: "To verify a source, fetch the specific entry or story record by ID.",
  },
};

export default function GuideContent() {
  const { locale } = useLanguage();
  const copy = guideCopy[locale];
  const sections = locale === "en" ? GUIDE_SECTIONS_EN : GUIDE_SECTIONS;

  return <main className="guide-shell">
    <header className="guide-header">
      <a className="guide-back" href="/">{copy.back}</a>
      <span className="guide-brand"><img src="/favicon.svg" alt="" width="28" height="28" />{BRAND_NAME} <small>{APP_RELEASE}</small><LanguageSwitch /></span>
    </header>
    <div className="guide-layout">
      <nav className="guide-index" aria-label={copy.title}><strong>{copy.title}</strong>{sections.map(section => <a key={section.id} href={`#${section.id}`}>{section.title}</a>)}</nav>
      <article className="guide-content">
        <header><p className="guide-kicker">{copy.title}</p><h1>{copy.heading}</h1><p>{copy.intro}</p></header>
        {sections.map((section, index) => <section id={section.id} className="guide-section" key={section.id}>
          <div className="guide-number">{String(index + 1).padStart(2, "0")}</div>
          <div><h2>{section.title}</h2><p className="guide-when">{section.when}</p><ol>{section.steps.map(step => <li key={step}>{step}</li>)}</ol>
            <div className="guide-example"><strong>{copy.example}</strong><p>“{section.example}”</p></div>
            <p className="guide-caution">{section.caution}</p>
          </div>
        </section>)}
        <footer className="guide-footer">{copy.footer}</footer>
      </article>
    </div>
  </main>;
}
