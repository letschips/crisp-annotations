import {
  type App,
  Modal,
  TextAreaComponent,
} from "obsidian";
import {
  type AnnotationColor,
  type AnnotationPlace,
  type AnnotationSpec,
} from "./annotation-syntax";
import type { CrispAnnotationsSettings } from "./settings";
import { buildAnnotationModalPresentation, previewTarget } from "./annotation-modal-presentation";
import { DEFAULT_SETTINGS } from "./settings";
import {
  ANNOTATION_LAYOUT_LABELS,
  ARROW_STROKE_LABELS,
  ARROW_STYLE_LABELS,
  COLOR_LABELS,
  FONT_MODE_LABELS,
  PLACE_LABELS,
} from "./constants";
import { t } from "./i18n";

interface PlaceDef {
  id: AnnotationPlace;
  angle: number;
  label: string;
  icon: string;
}

const PLACE_DEFS: PlaceDef[] = [
  { id: "top", angle: 0, label: t("上方", "Above"), icon: "↑" },
  { id: "top-right", angle: 45, label: t("右上", "Top right"), icon: "↗" },
  { id: "right", angle: 90, label: t("右侧", "Right"), icon: "→" },
  { id: "bottom-right", angle: 135, label: t("右下", "Bottom right"), icon: "↘" },
  { id: "bottom", angle: 180, label: t("下方", "Below"), icon: "↓" },
  { id: "bottom-left", angle: 225, label: t("左下", "Bottom left"), icon: "↙" },
  { id: "left", angle: 270, label: t("左侧", "Left"), icon: "←" },
  { id: "top-left", angle: 315, label: t("左上", "Top left"), icon: "↖" },
];

interface ColorDef {
  id: AnnotationColor;
  angle: number;
  label: string;
  bg: string;
}

const COLOR_DEFS: ColorDef[] = [
  { id: "neutral", angle: 0, label: t("中性", "Neutral"), bg: "#71717a" },
  { id: "amber", angle: 45, label: t("琥珀", "Amber"), bg: "#d97706" },
  { id: "orange", angle: 90, label: t("橙色", "Orange"), bg: "#ea580c" },
  { id: "blue", angle: 135, label: t("蓝色", "Blue"), bg: "#2563eb" },
  { id: "green", angle: 180, label: t("绿色", "Green"), bg: "#16a34a" },
  { id: "red", angle: 225, label: t("红色", "Red"), bg: "#dc2626" },
  { id: "purple", angle: 270, label: t("紫色", "Purple"), bg: "#9333ea" },
  { id: "rainbow", angle: 315, label: t("彩虹", "Rainbow"), bg: "conic-gradient(#ef4444,#f59e0b,#10b981,#3b82f6,#8b5cf6,#ef4444)" },
];

function bindRotaryDrag(container: HTMLElement, onAngle: (deg: number) => void): () => void {
  const win = container.ownerDocument.defaultView!;
  let endDrag = () => {};
  const onPointerDown = (downEv: PointerEvent) => {
    if (downEv.button !== 0 || (downEv.target as Element).closest("button, input, .crisp-radio-knob__custom-hub")) return;
    endDrag();
    const rect = container.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const update = (ev: PointerEvent) => {
      if (ev.pointerId !== downEv.pointerId) return;
      const dx = ev.clientX - cx;
      const dy = ev.clientY - cy;
      if (Math.hypot(dx, dy) < 10) return;
      onAngle((Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360);
    };
    const finish = (ev: PointerEvent) => {
      if (ev.pointerId === downEv.pointerId) endDrag();
    };
    endDrag = () => {
      win.removeEventListener("pointermove", update);
      win.removeEventListener("pointerup", finish);
      win.removeEventListener("pointercancel", finish);
      win.removeEventListener("blur", endDrag);
    };
    update(downEv);
    win.addEventListener("pointermove", update);
    win.addEventListener("pointerup", finish);
    win.addEventListener("pointercancel", finish);
    win.addEventListener("blur", endDrag);
  };
  container.addEventListener("pointerdown", onPointerDown);
  return () => { endDrag(); container.removeEventListener("pointerdown", onPointerDown); };
}

// Notes past this length start to crowd the page; the meter turns to the warning tone.
const NOTE_METER_SEGMENTS = 24;
const NOTE_METER_FULL = 60;
const NOTE_METER_WARN = 0.75;

export function noteMeterLevel(length: number): number {
  return Math.min(NOTE_METER_SEGMENTS, Math.ceil(length / NOTE_METER_FULL * NOTE_METER_SEGMENTS));
}

// Keeps a needle's rotation cumulative so it always turns the short way round.
export function nextNeedleAngle(current: number, target: number): number {
  const delta = (((target - current) % 360) + 540) % 360 - 180;
  return current + delta;
}

// Arrow keys and the wheel step a dial one detent clockwise (+1) or counter-clockwise (-1).
function dialStep(ev: KeyboardEvent): number {
  if (ev.key === "ArrowRight" || ev.key === "ArrowDown") return 1;
  if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") return -1;
  return 0;
}

function bindDialWheel(container: HTMLElement, onStep: (step: number) => void): () => void {
  let pending = 0;
  const onWheel = (ev: WheelEvent) => {
    ev.preventDefault();
    pending += Math.abs(ev.deltaY) >= Math.abs(ev.deltaX) ? ev.deltaY : ev.deltaX;
    while (Math.abs(pending) >= 40) {
      const step = Math.sign(pending);
      pending -= step * 40;
      onStep(step);
    }
  };
  container.addEventListener("wheel", onWheel, { passive: false });
  return () => container.removeEventListener("wheel", onWheel);
}

export class AnnotationModal extends Modal {
  private draft: AnnotationSpec;
  private customColor: string;
  private errorEl: HTMLElement | null = null;
  private noteInput: TextAreaComponent | null = null;
  private cleanups: Array<() => void> = [];

  constructor(
    app: App,
    initial: AnnotationSpec,
    private readonly editing: boolean,
    private readonly settings: CrispAnnotationsSettings,
    private readonly onOpenSettings: () => void,
    private readonly onSubmit: (spec: AnnotationSpec) => boolean | void,
    private readonly target = "",
  ) {
    super(app);
    this.draft = { ...initial };
    this.customColor = settings.customColor || "#3b82f6";
  }

  onOpen(): void {
    this.setTitle(this.editing ? t("编辑标注", "Edit annotation") : t("添加标注", "Add annotation"));
    this.modalEl.addClass("crisp-ann-dialog");
    this.modalEl.addClass("crisp-radio-dialog");
    this.contentEl.addClass("crisp-ann-modal");
    this.contentEl.addClass("crisp-radio-modal");
    this.contentEl.empty();

    // 1. Radio Header Bar: Gooey Balls SVG Icon + "Annotation" only
    const header = this.contentEl.createDiv({ cls: "crisp-radio-header" });
    const brand = header.createDiv({ cls: "crisp-radio-header__brand" });
    const iconSpan = brand.createSpan({ cls: "crisp-radio-header__icon" });
    iconSpan.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" width="22" height="22"><defs><filter id="crisp-gooey-filter"><feGaussianBlur in="SourceGraphic" result="y" stdDeviation="1.5"/><feColorMatrix in="y" result="z" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 18 -7"/><feBlend in="SourceGraphic" in2="z"/></filter></defs><g fill="currentColor" filter="url(#crisp-gooey-filter)"><circle cx="4" cy="12" r="3"><animate attributeName="cx" calcMode="spline" dur="0.75s" keySplines=".56,.52,.17,.98;.56,.52,.17,.98" repeatCount="indefinite" values="4;9;4"/><animate attributeName="r" calcMode="spline" dur="0.75s" keySplines=".56,.52,.17,.98;.56,.52,.17,.98" repeatCount="indefinite" values="3;8;3"/></circle><circle cx="15" cy="12" r="8"><animate attributeName="cx" calcMode="spline" dur="0.75s" keySplines=".56,.52,.17,.98;.56,.52,.17,.98" repeatCount="indefinite" values="15;20;15"/><animate attributeName="r" calcMode="spline" dur="0.75s" keySplines=".56,.52,.17,.98;.56,.52,.17,.98" repeatCount="indefinite" values="8;3;8"/></circle></g></svg>';
    const svg = iconSpan.querySelector("svg");
    const filterId = "crisp-gooey-" + Math.random().toString(36).slice(2);
    svg?.querySelector("filter")?.setAttribute("id", filterId);
    svg?.querySelector("g")?.setAttribute("filter", `url(#${filterId})`);
    if (this.contentEl.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      svg?.querySelectorAll("animate").forEach((el) => el.remove());
    }
    brand.createSpan({ cls: "crisp-radio-header__title", text: "Annotation" });

    // 2. Note Screen (LCD Cassette)
    const screen = this.contentEl.createDiv({ cls: "crisp-radio-screen" });
    const sTop = screen.createDiv({ cls: "crisp-radio-screen__top" });
    const recDot = sTop.createSpan({
      cls: "crisp-radio-screen__rec" + (this.draft.note ? " is-active" : ""),
      text: this.draft.note ? t("● 录入中", "● Typing") : t("● 等待输入", "● Waiting for input"),
    });
    const modeEl = sTop.createSpan({
      cls: "crisp-radio-screen__mode",
      text: this.target ? `「${previewTarget(this.target, 22)}」` : "MARKDOWN · NOTE",
    });
    if (this.target) modeEl.title = this.target;

    const sBody = screen.createDiv({ cls: "crisp-radio-screen__body" });
    const textComp = new TextAreaComponent(sBody);
    textComp.setPlaceholder(t("写一句简短笔记…", "Write a short note…"));
    textComp.setValue(this.draft.note || "");
    textComp.inputEl.rows = 2;
    textComp.inputEl.setAttribute("aria-label", t("标注笔记", "Annotation note"));
    textComp.inputEl.addClass("crisp-radio-screen__textarea");
    this.noteInput = textComp;

    const sBottom = screen.createDiv({ cls: "crisp-radio-screen__bottom" });
    const charEl = sBottom.createSpan({
      cls: "crisp-radio-screen__meta",
      text: "CHARS · " + (this.draft.note || "").length,
    });
    const meter = sBottom.createSpan({ cls: "crisp-radio-screen__scale", attr: { "aria-hidden": "true" } });
    const meterSegs = Array.from({ length: NOTE_METER_SEGMENTS }, (_, index) => meter.createSpan({
      cls: "crisp-radio-screen__seg" + (index >= NOTE_METER_SEGMENTS * NOTE_METER_WARN ? " is-warn" : ""),
    }));
    const updateMeter = (length: number) => {
      const level = noteMeterLevel(length);
      meterSegs.forEach((seg, index) => seg.classList.toggle("is-lit", index < level));
    };
    updateMeter((this.draft.note || "").length);

    textComp.inputEl.addEventListener("input", () => {
      const val = textComp.inputEl.value;
      this.draft.note = val;
      this.setError("");
      charEl.textContent = "CHARS · " + val.length;
      updateMeter(val.length);
      const hasText = val.trim().length > 0;
      recDot.textContent = hasText ? t("● 录入中", "● Typing") : t("● 等待输入", "● Waiting for input");
      recDot.classList.toggle("is-active", hasText);
    });

    this.errorEl = this.contentEl.createDiv({
      cls: "crisp-ann-modal__error crisp-radio-error",
      attr: { "aria-live": "polite" },
    });

    // 3. Middle Row: Placement Dial (Left), Highlight Switch (Center), Color Dial (Right)
    const controls = this.contentEl.createDiv({ cls: "crisp-radio-controls" });

    // 3A. Placement Dial
    const placePanel = controls.createDiv({ cls: "crisp-radio-panel crisp-radio-panel--place" });
    const placeHeader = placePanel.createDiv({ cls: "crisp-radio-panel__header" });
    const presentation = buildAnnotationModalPresentation(this.settings);
    const placeTitle = placeHeader.createSpan({ cls: "crisp-radio-panel__title", text: presentation.placementName });
    placeTitle.title = presentation.placementDescription;
    const placeBadge = placeHeader.createSpan({ cls: "crisp-radio-panel__badge" });

    const placeDial = placePanel.createDiv({
      cls: "crisp-radio-dial-container",
      attr: { "data-dial": "place" },
    });
    const placeBezel = placeDial.createDiv({ cls: "crisp-radio-dial-bezel" });
    const placeTicks = placeBezel.createDiv({ cls: "crisp-radio-dial-ticks" });
    const placeTickEls = new Map<AnnotationPlace, HTMLButtonElement>();

    for (const p of PLACE_DEFS) {
      const isSel = p.id === this.draft.place;
      const tick = placeTicks.createEl("button", {
        cls: `crisp-radio-dial-tick crisp-ann-modal__compass-btn${isSel ? " is-selected" : ""}`,
        attr: {
          type: "button",
          "data-id": p.id,
          title: PLACE_LABELS[p.id],
          "aria-label": PLACE_LABELS[p.id],
          "aria-pressed": String(isSel),
        },
      });
      tick.style.setProperty("--tick-angle", p.angle + "deg");
      tick.createSpan({ cls: "crisp-radio-dial-tick__marker" });
      tick.createSpan({ cls: "crisp-radio-dial-tick__icon", text: p.icon });
      placeTickEls.set(p.id, tick);
    }

    const placeKnob = placeBezel.createDiv({ cls: "crisp-radio-knob crisp-radio-knob--place" });
    const placeFace = placeKnob.createDiv({ cls: "crisp-radio-knob__face" });
    const placeNeedle = placeFace.createDiv({ cls: "crisp-radio-knob__needle" });
    placeNeedle.createDiv({ cls: "crisp-radio-knob__needle-line" });
    placeNeedle.createDiv({ cls: "crisp-radio-knob__needle-tip" });
    placeFace.createDiv({ cls: "crisp-radio-knob__center-cap" });

    let placeAngle = (PLACE_DEFS.find((p) => p.id === this.draft.place) || PLACE_DEFS[2]).angle;
    const updatePlace = (newPlace: AnnotationPlace) => {
      this.draft.place = newPlace;
      const pDef = PLACE_DEFS.find((p) => p.id === newPlace) || PLACE_DEFS[2];
      placeAngle = nextNeedleAngle(placeAngle, pDef.angle);
      placeNeedle.style.transform = `rotate(${placeAngle}deg)`;
      placeBadge.textContent = `POS: ${pDef.label}`;
      for (const [id, el] of placeTickEls) {
        const isSel = id === newPlace;
        el.classList.toggle("is-selected", isSel);
        el.setAttribute("aria-pressed", String(isSel));
        el.tabIndex = isSel ? 0 : -1;
      }
    };
    const stepPlace = (step: number, focus: boolean) => {
      const index = PLACE_DEFS.findIndex((p) => p.id === this.draft.place);
      const next = PLACE_DEFS[(index + step + PLACE_DEFS.length) % PLACE_DEFS.length];
      updatePlace(next.id);
      if (focus) placeTickEls.get(next.id)?.focus();
    };
    updatePlace(this.draft.place);

    for (const p of PLACE_DEFS) {
      const tick = placeTickEls.get(p.id);
      tick?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        updatePlace(p.id);
      });
      tick?.addEventListener("keydown", (ev) => {
        const step = dialStep(ev);
        if (!step) return;
        ev.preventDefault();
        stepPlace(step, true);
      });
    }
    this.cleanups.push(bindDialWheel(placeDial, (step) => stepPlace(step, false)));

    const unbindPlaceDrag = bindRotaryDrag(placeDial, (deg) => {
      const sector = Math.round(deg / 45) % 8;
      const matched = PLACE_DEFS.find((p) => Math.round(p.angle / 45) === sector) || PLACE_DEFS[0];
      if (matched.id !== this.draft.place) {
        updatePlace(matched.id);
      }
    });
    this.cleanups.push(unbindPlaceDrag);

    // 3B. Center Pill Switch: Highlight Target
    const pill = controls.createDiv({
      cls: `crisp-radio-pill-switch${this.draft.mark ? " is-active" : ""}`,
      attr: { role: "switch", "aria-checked": String(this.draft.mark), "aria-label": t("目标文字高亮", "Highlight target text"), tabindex: "0", title: t("点击切换目标文字高亮", "Click to toggle target text highlight") },
    });
    const pillIcon = pill.createDiv({ cls: "crisp-radio-pill-switch__icon" });
    pillIcon.createDiv({ cls: "crisp-radio-pill-switch__led" });
    const pillText = pill.createDiv({ cls: "crisp-radio-pill-switch__text" });
    const pillLabel = pillText.createSpan({
      cls: "crisp-radio-pill-switch__label",
      text: this.draft.mark ? t("高亮 · ON", "Highlight · ON") : t("高亮 · OFF", "Highlight · OFF"),
    });
    pillText.createSpan({ cls: "crisp-radio-pill-switch__sub", text: t("文字底色", "Text background") });

    const toggleMark = () => {
      this.draft.mark = !this.draft.mark;
      pill.classList.toggle("is-active", this.draft.mark);
      pill.setAttribute("aria-checked", String(this.draft.mark));
      pillLabel.textContent = this.draft.mark ? t("高亮 · ON", "Highlight · ON") : t("高亮 · OFF", "Highlight · OFF");
    };
    pill.addEventListener("click", toggleMark);
    pill.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        toggleMark();
      }
    });

    // 3C. Color Dial
    const colorPanel = controls.createDiv({ cls: "crisp-radio-panel crisp-radio-panel--color" });
    const colorHeader = colorPanel.createDiv({ cls: "crisp-radio-panel__header" });
    colorHeader.createSpan({ cls: "crisp-radio-panel__title", text: t("标注颜色", "Annotation color") });
    const colorBadge = colorHeader.createSpan({ cls: "crisp-radio-panel__badge" });

    const colorDial = colorPanel.createDiv({
      cls: "crisp-radio-dial-container",
      attr: { "data-dial": "color" },
    });
    const colorBezel = colorDial.createDiv({ cls: "crisp-radio-dial-bezel" });
    const colorDotEls = new Map<AnnotationColor, HTMLButtonElement>();

    for (const c of COLOR_DEFS) {
      const isSel = c.id === this.draft.color;
      const dot = colorBezel.createEl("button", {
        cls: `crisp-radio-dial-color-pip crisp-ann-modal__color-swatch${isSel ? " is-selected" : ""}`,
        attr: {
          type: "button",
          "data-color": c.id,
          title: COLOR_LABELS[c.id],
          "aria-label": `${COLOR_LABELS[c.id]} annotation color`,
          "aria-pressed": String(isSel),
        },
      });
      dot.style.setProperty("--pip-angle", c.angle + "deg");
      const pipCore = dot.createSpan({ cls: "crisp-radio-dial-color-pip__core" });
      pipCore.style.background = c.bg;
      colorDotEls.set(c.id, dot);
    }

    const colorKnob = colorBezel.createDiv({ cls: "crisp-radio-knob crisp-radio-knob--color" });
    const colorFace = colorKnob.createDiv({ cls: "crisp-radio-knob__face" });
    const colorNeedle = colorFace.createDiv({ cls: "crisp-radio-knob__needle" });
    colorNeedle.createDiv({ cls: "crisp-radio-knob__needle-line" });
    colorNeedle.createDiv({ cls: "crisp-radio-knob__needle-tip" });

    // Center Custom Color Hub
    const customHub = colorFace.createDiv({
      cls: `crisp-radio-knob__custom-hub${this.draft.color === "custom" ? " is-selected" : ""}`,
      attr: { role: "button", tabindex: "0", "aria-label": t("自定义颜色（全局）", "Custom color (global)"), title: t("自定义颜色（保存后应用于所有自定义色标注）", "Custom color (applies to all annotations using the custom color once saved)") },
    });
    const customJewel = customHub.createDiv({ cls: "crisp-radio-knob__custom-jewel" });
    const curCustomHex = this.customColor;
    customJewel.style.backgroundColor = curCustomHex;
    customHub.createSpan({ cls: "crisp-radio-knob__custom-label", text: "HEX" });

    const hiddenPicker = customHub.createEl("input", {
      cls: "crisp-radio-hidden-color-picker",
      attr: { type: "color", value: curCustomHex },
    });

    let colorAngle = (COLOR_DEFS.find((c) => c.id === this.draft.color) || COLOR_DEFS[0]).angle;
    const updateColor = (newColor: AnnotationColor) => {
      this.draft.color = newColor;
      if (newColor === "custom") {
        colorNeedle.style.opacity = "0.25";
        colorAngle = nextNeedleAngle(colorAngle, 0);
        colorNeedle.style.transform = `rotate(${colorAngle}deg)`;
        customHub.classList.add("is-selected");
        const hexVal = this.customColor;
        customJewel.style.backgroundColor = hexVal;
        colorBadge.textContent = "COL: " + hexVal.toUpperCase();
        for (const [id, el] of colorDotEls) {
          el.classList.remove("is-selected");
          el.setAttribute("aria-pressed", "false");
          el.tabIndex = id === COLOR_DEFS[0].id ? 0 : -1;
        }
      } else {
        colorNeedle.style.opacity = "1";
        customHub.classList.remove("is-selected");
        const cDef = COLOR_DEFS.find((c) => c.id === newColor) || COLOR_DEFS[1];
        colorAngle = nextNeedleAngle(colorAngle, cDef.angle);
        colorNeedle.style.transform = `rotate(${colorAngle}deg)`;
        colorBadge.textContent = "COL: " + cDef.label;
        for (const [id, el] of colorDotEls) {
          const isSel = id === newColor;
          el.classList.toggle("is-selected", isSel);
          el.setAttribute("aria-pressed", String(isSel));
          el.tabIndex = isSel ? 0 : -1;
        }
      }
    };
    updateColor(this.draft.color);

    const stepColor = (step: number, focus: boolean) => {
      const index = COLOR_DEFS.findIndex((c) => c.id === this.draft.color);
      // From the custom hub, the first step lands on the top pip or its neighbour.
      const next = COLOR_DEFS[index < 0
        ? (step > 0 ? 0 : COLOR_DEFS.length - 1)
        : (index + step + COLOR_DEFS.length) % COLOR_DEFS.length];
      updateColor(next.id);
      if (focus) colorDotEls.get(next.id)?.focus();
    };
    for (const c of COLOR_DEFS) {
      const pip = colorDotEls.get(c.id);
      pip?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        updateColor(c.id);
      });
      pip?.addEventListener("keydown", (ev) => {
        const step = dialStep(ev);
        if (!step) return;
        ev.preventDefault();
        stepColor(step, true);
      });
    }
    this.cleanups.push(bindDialWheel(colorDial, (step) => stepColor(step, false)));

    const unbindColorDrag = bindRotaryDrag(colorDial, (deg) => {
      const sector = Math.round(deg / 45) % 8;
      const matched = COLOR_DEFS.find((c) => Math.round(c.angle / 45) === sector) || COLOR_DEFS[0];
      if (matched.id !== this.draft.color) {
        updateColor(matched.id);
      }
    });
    this.cleanups.push(unbindColorDrag);

    customHub.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (ev.target !== hiddenPicker) hiddenPicker.click();
    });

    customHub.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); hiddenPicker.click(); }
    });
    hiddenPicker.addEventListener("input", (ev) => {
      const val = (ev.target as HTMLInputElement).value;
      this.customColor = val;
      customJewel.style.backgroundColor = val;
      updateColor("custom");
    });

    // 4. Reading Appearance Section: 4 Chunky Tactile Push Keys
    const appSection = this.contentEl.createDiv({ cls: "crisp-radio-appearance-section" });
    const appHeader = appSection.createDiv({ cls: "crisp-radio-appearance-header" });
    appHeader.createSpan({ cls: "crisp-radio-appearance-title", text: t("阅读外观", "Reading appearance") });

    const blocksContainer = appSection.createDiv({ cls: "crisp-radio-blocks" });
    const s = this.settings;
    const blockData = () => [
      { tag: t("布局", "Layout"), val: ANNOTATION_LAYOUT_LABELS[s.annotationLayout] || t("内联", "Inline"), changed: s.annotationLayout !== DEFAULT_SETTINGS.annotationLayout },
      { tag: t("箭头", "Arrow"), val: ARROW_STYLE_LABELS[s.arrowStyle] || t("手绘", "Hand-drawn"), changed: s.arrowStyle !== DEFAULT_SETTINGS.arrowStyle },
      { tag: t("线型", "Line style"), val: ARROW_STROKE_LABELS[s.arrowStrokeStyle] || t("实线", "Solid"), changed: s.arrowStrokeStyle !== DEFAULT_SETTINGS.arrowStrokeStyle },
      { tag: t("字体", "Font"), val: FONT_MODE_LABELS[s.annotationFontMode] || t("内置手写体", "Built-in handwriting"), changed: s.annotationFontMode !== DEFAULT_SETTINGS.annotationFontMode },
    ];

    for (const b of blockData()) {
      const block = blocksContainer.createEl("button", {
        cls: "crisp-radio-block" + (b.changed ? " is-changed" : ""),
        attr: { type: "button", title: t("点击打开外观设置", "Click to open appearance settings") },
      });
      const bTop = block.createDiv({ cls: "crisp-radio-block__top" });
      bTop.createSpan({ cls: "crisp-radio-block__led" });
      bTop.createSpan({ cls: "crisp-radio-block__tag", text: b.tag });
      block.createDiv({ cls: "crisp-radio-block__val", text: b.val });
      block.addEventListener("click", () => this.onOpenSettings());
    }

    // Settings opens above this modal; refresh summaries when focus returns without rebuilding the draft.
    this.contentEl.addEventListener("focusin", () => {
      const data = blockData();
      blocksContainer.querySelectorAll(".crisp-radio-block").forEach((el, index) => {
        el.classList.toggle("is-changed", Boolean(data[index]?.changed));
        const val = el.querySelector(".crisp-radio-block__val");
        if (val) val.textContent = data[index]?.val || "";
      });
      const current = buildAnnotationModalPresentation(this.settings);
      placeTitle.textContent = current.placementName;
      placeTitle.title = current.placementDescription;
    });

    // 5. Action Buttons Footer: Appearance Button on Left, Cancel & Submit on Right
    const footer = this.contentEl.createDiv({ cls: "crisp-radio-footer" });

    const footerLeft = footer.createDiv({ cls: "crisp-radio-footer__left" });
    const appBtn = footerLeft.createEl("button", {
      cls: "crisp-radio-appearance-btn",
      attr: { type: "button" },
    });
    appBtn.createSpan({ cls: "crisp-radio-appearance-btn__icon", text: "⚙" });
    appBtn.createSpan({ cls: "crisp-radio-appearance-btn__text", text: t("外观设置 ↗", "Appearance settings ↗") });
    appBtn.addEventListener("click", () => this.onOpenSettings());

    const footerRight = footer.createDiv({ cls: "crisp-radio-footer__right" });
    const cancelBtn = footerRight.createEl("button", {
      cls: "crisp-radio-btn crisp-radio-btn--cancel",
      attr: { type: "button" },
    });
    cancelBtn.createSpan({ cls: "crisp-radio-btn__key", text: "ESC" });
    cancelBtn.createSpan({ cls: "crisp-radio-btn__text", text: t("取消", "Cancel") });
    cancelBtn.addEventListener("click", () => this.close());

    const submitBtn = footerRight.createEl("button", {
      cls: "crisp-radio-btn crisp-radio-btn--submit",
      attr: { type: "button" },
    });
    submitBtn.createSpan({ cls: "crisp-radio-btn__led" });
    submitBtn.createSpan({ cls: "crisp-radio-btn__text", text: this.editing ? t("保存修改", "Save changes") : t("添加标注", "Add annotation") });
    submitBtn.createSpan({ cls: "crisp-radio-btn__key", text: /Mac/i.test(navigator.platform) ? "⌘ ↵" : "Ctrl ↵" });
    submitBtn.addEventListener("click", () => this.submit());

    this.scope.register(["Mod"], "Enter", (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return true;
      ev.preventDefault();
      this.submit();
      return false;
    });
    this.scope.register([], "Escape", (ev) => {
      ev.preventDefault();
      this.close();
      return false;
    });

    window.setTimeout(() => {
      this.noteInput?.inputEl.focus();
    }, 30);
  }

  onClose(): void {
    for (const fn of this.cleanups) {
      try {
        fn();
      } catch {
        // noop
      }
    }
    this.cleanups = [];
    this.errorEl = null;
    this.noteInput = null;
    this.contentEl.empty();
  }

  private setError(message: string): void {
    if (!this.errorEl) {
      return;
    }
    this.errorEl.textContent = message;
    this.errorEl.classList.toggle(
      "crisp-ann-modal__error--visible",
      Boolean(message),
    );
  }

  private submit(): void {
    const note = this.draft.note.trim();
    if (!note) {
      this.setError(t("请先写一句简短笔记。", "Write a short note first."));
      this.noteInput?.inputEl.focus();
      return;
    }
    // Settings are applied before onSubmit persists them, and rolled back if the write is refused.
    const previous = {
      lastUsedPlace: this.settings.lastUsedPlace,
      lastUsedColor: this.settings.lastUsedColor,
      lastUsedMark: this.settings.lastUsedMark,
      customColor: this.settings.customColor,
    };
    if (this.settings.rememberLastChoice) {
      this.settings.lastUsedPlace = this.draft.place;
      this.settings.lastUsedColor = this.draft.color;
      this.settings.lastUsedMark = this.draft.mark;
    }
    if (this.draft.color === "custom") this.settings.customColor = this.customColor;
    if (this.onSubmit({ ...this.draft, note }) === false) {
      Object.assign(this.settings, previous);
      this.setError(t("文档已变化，未写入标注。请复制笔记后重新选择目标。", "The document changed and the annotation wasn't written. Copy your note and select the target again."));
      return;
    }
    this.close();
  }
}
