import type { CrispAnnotationsSettings } from "./settings";
import { t } from "./i18n";

export interface AnnotationModalPresentation {
  placementDescription: string;
  placementName: string;
  summary: string;
}

const LAYOUT_LABELS: Record<CrispAnnotationsSettings["annotationLayout"], string> = {
  inline: t("内联", "Inline"),
  "smart-margins": t("智能页边", "Smart margins"),
  "left-margin": t("左侧页边", "Left margin"),
  "right-margin": t("右侧页边", "Right margin"),
};

const ARROW_LABELS: Record<CrispAnnotationsSettings["arrowStyle"], string> = {
  "hand-drawn": t("手绘", "Hand-drawn"),
  straight: t("直线", "Straight"),
  "custom-curve": t("自定义曲线", "Custom curve"),
  spiral: t("螺旋", "Spiral"),
  wavy: t("波浪线", "Wavy"),
  "double-underline": t("双线", "Double underline"),
};

const STROKE_LABELS: Record<CrispAnnotationsSettings["arrowStrokeStyle"], string> = {
  solid: t("实线", "Solid"),
  dashed: t("虚线", "Dashed"),
};

const FONT_LABELS: Record<CrispAnnotationsSettings["annotationFontMode"], string> = {
  handwritten: t("内置手写体", "Built-in handwriting"),
  body: t("跟随正文", "Match body text"),
  custom: t("自定义字体", "Custom font"),
};

export function buildAnnotationModalPresentation(
  settings: CrispAnnotationsSettings,
): AnnotationModalPresentation {
  const usesMargins = settings.annotationLayout !== "inline";
  return {
    placementDescription: usesMargins
      ? t("首选侧；智能页边可能重新平衡它的位置。", "Preferred side. Smart margins may rebalance its position.")
      : t("标签相对目标文字的摆放位置。", "Where the label sits relative to the target text."),
    placementName: usesMargins ? t("首选位置", "Preferred placement") : t("位置", "Placement"),
    summary: [
      LAYOUT_LABELS[settings.annotationLayout],
      ARROW_LABELS[settings.arrowStyle],
      STROKE_LABELS[settings.arrowStrokeStyle],
      FONT_LABELS[settings.annotationFontMode],
    ].join(" · "),
  };
}

// Shortens an annotation target by visual width; wide (CJK) characters count double.
export function previewTarget(target: string, maxUnits = 24): string {
  const chars = [...target.replace(/\s+/g, " ").trim()];
  let units = 0;
  for (const [index, char] of chars.entries()) {
    units += /[\u1100-\uffff]/.test(char) ? 2 : 1;
    if (units > maxUnits) return chars.slice(0, index).join("").trimEnd() + "…";
  }
  return chars.join("");
}
