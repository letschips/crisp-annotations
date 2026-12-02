import {
  type App,
  Modal,
  Setting,
  type TextComponent,
} from "obsidian";
import type { AnnotationSpec } from "./annotation-syntax";
import { t } from "./i18n";

export class QuickAnnotationModal extends Modal {
  private noteValue = "";
  private inputComponent: TextComponent | null = null;
  private errorEl: HTMLElement | null = null;

  constructor(
    app: App,
    private readonly targetText: string,
    private readonly initialSpec: AnnotationSpec,
    private readonly onSubmit: (spec: AnnotationSpec) => boolean | void,
  ) {
    super(app);
    this.noteValue = initialSpec.note;
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    contentEl.empty();
    modalEl.addClass("crisp-ann-quick-modal");

    const editing = this.initialSpec.note.length > 0;
    contentEl.createEl("h3", {
      cls: "crisp-ann-quick-modal__title",
      text: editing ? t("编辑快速标注", "Edit quick annotation") : t("快速标注", "Quick annotation"),
    });

    contentEl.createDiv({
      cls: "crisp-ann-quick-modal__target",
      text: t(`目标: "${this.targetText}"`, `Target: "${this.targetText}"`),
    });

    new Setting(contentEl)
      .setClass("crisp-ann-quick-modal__field")
      .addText((text) => {
        this.inputComponent = text;
        text
          .setPlaceholder(t("输入笔记后按 Enter...", "Type a note, then press Enter..."))
          .setValue(this.noteValue)
          .onChange((val) => {
            this.noteValue = val;
            this.clearError();
          });
        text.inputEl.addClass("crisp-ann-quick-modal__input");
        text.inputEl.addEventListener("keydown", (evt: KeyboardEvent) => {
          if (evt.key === "Enter" && !evt.isComposing && evt.keyCode !== 229) {
            evt.preventDefault();
            this.submit();
          }
        });
      });

    this.errorEl = contentEl.createDiv({
      cls: "crisp-ann-quick-modal__error",
      attr: { "aria-live": "polite" },
    });

    const footerEl = contentEl.createDiv("crisp-ann-quick-modal__footer");
    const cancelBtn = footerEl.createEl("button", { text: t("取消", "Cancel") });
    cancelBtn.addEventListener("click", () => this.close());

    const submitBtn = footerEl.createEl("button", {
      cls: "mod-cta",
      text: editing ? t("保存修改", "Save changes") : t("添加笔记", "Add note"),
    });
    submitBtn.addEventListener("click", () => this.submit());

    window.setTimeout(() => {
      this.inputComponent?.inputEl.focus();
      this.inputComponent?.inputEl.select();
    }, 30);
  }

  private submit(): void {
    const note = this.noteValue.trim();
    if (!note) {
      if (this.errorEl) {
        this.errorEl.textContent = t("请先写一句简短笔记。", "Write a short note first.");
      }
      this.inputComponent?.inputEl.focus();
      return;
    }

    const finalSpec: AnnotationSpec = {
      ...this.initialSpec,
      note,
    };
    if (this.onSubmit(finalSpec) === false) {
      if (this.errorEl) this.errorEl.textContent = t("文档已变化，未写入标注。请复制笔记后重新选择目标。", "The document changed and the annotation wasn't written. Copy your note and select the target again.");
      return;
    }
    this.close();
  }

  private clearError(): void {
    if (this.errorEl) {
      this.errorEl.textContent = "";
    }
  }

  onClose(): void {
    this.inputComponent = null;
    this.errorEl = null;
    this.contentEl.empty();
  }
}
