import type { AnnotationMatch } from "./annotation-syntax";
import { COLOR_LABELS, PLACE_LABELS } from "./constants";
import { t } from "./i18n";

export function formatAnnotationsSummary(matches: AnnotationMatch[]): string {
  return [
    t(`# Crisp 标注汇总（${matches.length}）`, `# Crisp annotations summary (${matches.length})`),
    "",
    ...matches.map(({ target, spec }, index) => {
      const details = [COLOR_LABELS[spec.color], PLACE_LABELS[spec.place]];
      if (!spec.mark) {
        details.push(t("无高亮", "No highlight"));
      }
      return t(
        `${index + 1}. **${target.replace(/\s*\n\s*/g, " ")}**（${details.join(" · ")}）：${spec.note}`,
        `${index + 1}. **${target.replace(/\s*\n\s*/g, " ")}** (${details.join(" · ")}): ${spec.note}`,
      );
    }),
  ].join("\n");
}
