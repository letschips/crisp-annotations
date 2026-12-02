import type { AnnotationPlace, AnnotationColor } from "./annotation-syntax";
import type { AnnotationFontMode, ArrowStyle, ArrowStrokeStyle, AnnotationLayout } from "./settings";
import { t } from "./i18n";

export const PLACE_LABELS: Record<AnnotationPlace, string> = {
  top: t("上方", "Above"),
  "top-right": t("右上方", "Top right"),
  right: t("右侧", "Right"),
  "bottom-right": t("右下方", "Bottom right"),
  bottom: t("下方", "Below"),
  "bottom-left": t("左下方", "Bottom left"),
  left: t("左侧", "Left"),
  "top-left": t("左上方", "Top left"),
};

export const COLOR_LABELS: Record<AnnotationColor, string> = {
  neutral: t("中性", "Neutral"),
  amber: t("琥珀", "Amber"),
  orange: t("橙色", "Orange"),
  blue: t("蓝色", "Blue"),
  green: t("绿色", "Green"),
  red: t("红色", "Red"),
  purple: t("紫色", "Purple"),
  rainbow: t("彩虹", "Rainbow"),
  custom: t("自定义", "Custom"),
};

export const ARROW_STYLE_LABELS: Record<ArrowStyle, string> = {
  "hand-drawn": t("手绘", "Hand-drawn"),
  straight: t("直线", "Straight"),
  "custom-curve": t("自定义曲线", "Custom curve"),
  spiral: t("螺旋", "Spiral"),
  wavy: t("波浪线", "Wavy"),
  "double-underline": t("双线", "Double underline"),
};

export const FONT_MODE_LABELS: Record<AnnotationFontMode, string> = {
  handwritten: t("内置手写体", "Built-in handwriting"),
  body: t("跟随正文", "Match body text"),
  custom: t("自定义字体", "Custom font"),
};

export const ARROW_STROKE_LABELS: Record<ArrowStrokeStyle, string> = {
  solid: t("实线", "Solid"),
  dashed: t("虚线", "Dashed"),
};

export const ANNOTATION_LAYOUT_LABELS: Record<AnnotationLayout, string> = {
  inline: t("内联", "Inline"),
  "smart-margins": t("智能页边", "Smart margins"),
  "left-margin": t("左侧页边", "Left margin"),
  "right-margin": t("右侧页边", "Right margin"),
};
