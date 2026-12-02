// 界面语言跟随 Obsidian：中文（含繁体）显示中文，其他语言显示英文。
import { afterEach, describe, expect, it, vi } from "vitest";

async function load(language: string) {
  (globalThis as { __crispTestLanguage?: string }).__crispTestLanguage = language;
  vi.resetModules();
  const constants = await import("../src/constants");
  const validation = await import("../src/validation");
  const exportSummary = await import("../src/export-summary");
  const syntax = await import("../src/annotation-syntax");
  return { constants, validation, exportSummary, syntax };
}

afterEach(() => {
  delete (globalThis as { __crispTestLanguage?: string }).__crispTestLanguage;
});

describe("interface language", () => {
  it("shows English when Obsidian is English", async () => {
    const { constants, validation, exportSummary, syntax } = await load("en");
    expect(constants.COLOR_LABELS.red).toBe("Red");
    expect(constants.PLACE_LABELS["top-right"]).toBe("Top right");
    expect(validation.validateAnnotationTarget(" a").error).toBe("The annotation target can't start or end with whitespace.");
    const summary = exportSummary.formatAnnotationsSummary(syntax.findAnnotations('==x=={ann note="n" color=red}'));
    expect(summary).toContain("# Crisp annotations summary (1)");
  });

  it("keeps Chinese for zh and zh-TW", async () => {
    for (const language of ["zh", "zh-TW"]) {
      const { constants, validation } = await load(language);
      expect(constants.COLOR_LABELS.red).toBe("红色");
      expect(validation.validateAnnotationTarget(" a").error).toBe("标注目标首尾不能有空白。");
    }
  });

  it("falls back to English for other languages", async () => {
    const { constants } = await load("ja");
    expect(constants.COLOR_LABELS.red).toBe("Red");
  });
});
