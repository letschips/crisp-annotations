import * as obsidian from "obsidian";

// 界面语言跟随 Obsidian：中文（含繁体）显示中文，其他语言显示英文；读不到（测试）时用中文。
const UI_ZH = (() => {
  try {
    const getLanguage = (obsidian as { getLanguage?: () => string }).getLanguage;
    if (typeof getLanguage === "function") return /^zh\b/i.test(getLanguage() || "en");
    return /^zh\b/i.test(window.localStorage.getItem("language") || "en");
  } catch {
    return true;
  }
})();

export const t = (zh: string, en: string): string => (UI_ZH ? zh : en);
