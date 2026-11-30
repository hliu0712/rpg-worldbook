import type { Metadata } from "next";
import "./globals.css";
import { BRAND_TITLE, BRAND_DESCRIPTION } from "../lib/brand";


export const metadata: Metadata = {
  title: BRAND_TITLE,
  icons: { icon: "/favicon.svg" },
  openGraph: { title: BRAND_TITLE, description: BRAND_DESCRIPTION },
  description: BRAND_DESCRIPTION,
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
