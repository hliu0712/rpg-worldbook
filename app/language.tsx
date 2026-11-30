"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { BRAND_NAME } from "../lib/brand";
import { LANGUAGE_COOKIE, type Locale } from "../lib/locale";
import { EN_MESSAGES } from "./en";

type Translate = (text: string, ...values: unknown[]) => string;

const LanguageContext = createContext<{ locale: Locale; t: Translate; setLocale: (locale: Locale) => void } | null>(null);

export function LanguageProvider({ initial, children }: { initial: Locale; children: ReactNode }) {
  const [locale, setLocale] = useState(initial);
  useEffect(() => {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
    const pageTitles: Record<string, Record<Locale, string>> = {
      "/guide": { zh: "使用指南", en: "User guide" },
      "/archive": { zh: "历史快照归档", en: "Checkpoint archive" },
    };
    const title = pageTitles[window.location.pathname]?.[locale];
    document.title = title ? `${BRAND_NAME} · ${title}` : BRAND_NAME;
  }, [locale]);

  const language = useMemo(() => ({
    locale,
    t(text: string, ...values: unknown[]) {
      const message = locale === "en" && Object.hasOwn(EN_MESSAGES, text) ? EN_MESSAGES[text] : text;
      return message.replace(/\{(\d+)\}/g, (match, index) => Number(index) < values.length ? String(values[Number(index)]) : match);
    },
    setLocale(next: Locale) {
      document.cookie = `${LANGUAGE_COOKIE}=${next}; Path=/; Max-Age=31536000; SameSite=Lax`;
      setLocale(next);
    },
  }), [locale]);

  return <LanguageContext.Provider value={language}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  const language = useContext(LanguageContext);
  if (!language) throw new Error("LanguageProvider is missing");
  return language;
}

export function LanguageSwitch() {
  const { locale, setLocale } = useLanguage();
  const next = locale === "zh" ? "en" : "zh";
  return <button type="button" className="language-switch" lang={next === "zh" ? "zh-CN" : "en"} onClick={() => setLocale(next)}>
    {next === "en" ? "English" : "中文"}
  </button>;
}
