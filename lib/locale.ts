export type Locale = "zh" | "en";

export const LANGUAGE_COOKIE = "worldbook_language";

export function initialLocale(cookie: string | undefined, acceptLanguage: string | null): Locale {
  if (cookie === "zh" || cookie === "en") return cookie;
  if (!acceptLanguage) return "zh";

  const preferred = acceptLanguage.split(",").map((part) => {
    const [tag, weight] = part.trim().toLowerCase().split(";");
    const quality = weight?.trim().match(/^q=(\d+(?:\.\d+)?)$/)?.[1];
    return { language: tag.split("-")[0], quality: quality === undefined ? 1 : Number(quality) };
  }).sort((a, b) => b.quality - a.quality);

  for (const { language, quality } of preferred) {
    if (quality > 0 && (language === "en" || language === "zh")) return language;
  }
  return "en";
}
