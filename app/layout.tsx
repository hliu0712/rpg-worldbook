import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { BRAND_NAME, BRAND_TITLE, BRAND_DESCRIPTION } from "../lib/brand";
import { initialLocale, LANGUAGE_COOKIE } from "../lib/locale";
import { LanguageProvider } from "./language";
import "./globals.css";

export const metadata: Metadata = {
  title: BRAND_TITLE,
  applicationName: BRAND_NAME,
  icons: { icon: "/favicon.svg" },
  openGraph: { title: BRAND_NAME, description: BRAND_DESCRIPTION },
  description: BRAND_DESCRIPTION,
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const [cookieStore, requestHeaders] = await Promise.all([cookies(), headers()]);
  const locale = initialLocale(cookieStore.get(LANGUAGE_COOKIE)?.value, requestHeaders.get("accept-language"));
  return <html lang={locale === "zh" ? "zh-CN" : "en"}>
    <body><LanguageProvider initial={locale}>{children}</LanguageProvider></body>
  </html>;
}
