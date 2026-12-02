import {
  type ColorComponent,
  type Editor,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  setIcon,
  type TextComponent,
  type TFile,
  type WorkspaceLeaf,
} from "obsidian";
import { preserveUnreadableData, verifyDataWrite } from "./data-safety";
import {
  addDraft,
  adoptOrphanDrafts,
  draftCutRange,
  draftsFor,
  newDraftId,
  normalizeDrafts,
  removeDraft,
  renameDraftPath,
  type DraftAction,
  type DraftMap,
} from "./drafts";
import { AnnotationModal } from "./annotation-modal";
import { SimpleAnnotationModal } from "./annotation-sheet-modal";
import { QuickAnnotationModal } from "./quick-annotation-modal";
import {
  ANNOTATION_COLORS,
  ANNOTATION_PLACES,
  findAnnotationAt,
  findAnnotations,
  serializeAnnotation,
  type AnnotationColor,
  type AnnotationMatch,
  type AnnotationPlace,
  type AnnotationSpec,
} from "./annotation-syntax";
import { createAnnotationEditorExtension } from "./editor-extension";
import { addAnnotationContextMenuItem } from "./editor-menu";
import { CRISP_ANNOTATION_ICON_NAME, registerIcons } from "./icons";
import {
  applyArrowAppearanceSettings,
  clearArrowAppearanceSettings,
} from "./arrow-settings";
import {
  applyAnnotationFontSettings,
  clearAnnotationFontSettings,
} from "./font-settings";
import { MarginLayoutManager } from "./margin-layout";
import {
  CrispAnnotationsOutlineView,
  OUTLINE_VIEW_TYPE,
  type OutlineAnnotationAction,
  type OutlineDraftHost,
  type OutlineAnnotationContext,
} from "./outline-view";
import { inheritSiblingLicense, normalizeLicenseCode, verifyLicenseCode, type LicenseVerifyResult } from "./license";
import { annotationsEntitled, applyEntitlement, onEntitlementChange } from "./entitlement";

// Every gate calls this module function, not a method that could be replaced on the instance.
function requireEntitled(plugin: object, feature: string): boolean {
  if (annotationsEntitled(plugin)) return true;
  new Notice(t(`🔒 ${feature}需要激活 Crisp Annotations，请在插件设置中输入 Crisp 授权码。`, `🔒 ${feature} requires activating Crisp Annotations. Enter your Crisp license key in the plugin settings.`));
  return false;
}
import { findPulseMemoApi, sendAnnotationToPulse } from "./pulse-memo";
import {
  renderAnnotationsInElement,
  resetAnnotationMaskState,
} from "./reading-renderer";
import { renderAboutCard } from "./settings-about";
import {
  ANNOTATION_FONT_MODES,
  ANNOTATION_LAYOUTS,
  ARROW_STROKE_STYLES,
  ARROW_STYLES,
  COLOR_THEME_LABELS,
  COLOR_THEMES,
  DEFAULT_SETTINGS,
  normalizeHexColor,
  normalizeSettings,
  type AnnotationFontMode,
  type AnnotationLayout,
  type ArrowStrokeStyle,
  type ArrowStyle,
  type DialogStyle,
  type ColorTheme,
  type CrispAnnotationsSettings,
} from "./settings";
import {
  ANNOTATION_LAYOUT_LABELS,
  ARROW_STROKE_LABELS,
  ARROW_STYLE_LABELS,
  COLOR_LABELS,
  FONT_MODE_LABELS,
  PLACE_LABELS,
} from "./constants";
import { normalizeAnnotationTarget, validateAnnotationTarget } from "./validation";
import {
  VaultAnnotationIndex,
  type VaultMarkdownFile,
} from "./vault-annotation-index";
import {
  findReferencedAnnotation,
  transformReferencedAnnotation,
} from "./annotation-reference";
import {
  findAdjacentAnnotation,
  type AnnotationNavigationDirection,
} from "./annotation-navigation";
import { findClosestVisibleAnnotationIndex } from "./reading-position";
import { formatAnnotationsSummary } from "./export-summary";
import { t } from "./i18n";

interface ReadingSourceIndex {
  annotations: AnnotationMatch[];
  lineOffsets: number[];
  source: string;
}

export default class CrispAnnotationsPlugin extends Plugin {

  private dataWriteBlocked = false;
  // Paragraphs parked per note; stored next to the settings in data.json.
  private drafts: DraftMap = {};

  // Never overwrite a data.json that could not be read and could not be backed up either.
  // Every save carries the drafts, so a settings save can never write data.json without them.
  async saveData(data: unknown): Promise<void> {
    if (this.dataWriteBlocked) return;
    await super.saveData(this.withDrafts(data));
  }

  private withDrafts(data: unknown): unknown {
    return data && typeof data === "object" ? { ...data, drafts: this.drafts } : data;
  }

  // loadData() yields undefined when data.json exists but cannot be read; keep a copy before defaults take over.
  private async protectUnreadableData(raw: unknown): Promise<void> {
    if (raw !== undefined) return;
    const result = await preserveUnreadableData(this.app.vault.adapter, `${this.manifest.dir}/data.json`);
    if (result.state === "preserved") {
      new Notice(t(`Crisp Annotations 的设置文件无法读取，已备份为 ${result.backupPath.split("/").pop()} 并恢复默认设置。`, `Crisp Annotations: the settings file couldn't be read. It was backed up as ${result.backupPath.split("/").pop()} and defaults were restored.`), 12000);
    } else if (result.state === "failed") {
      this.dataWriteBlocked = true;
      console.error("Crisp Annotations could not back up unreadable data.json", result.error);
      new Notice(t("Crisp Annotations 的设置文件无法读取，也无法备份。为保护原文件，本次运行不会保存设置。", "Crisp Annotations: the settings file couldn't be read or backed up. To protect the original file, settings won't be saved in this session."), 0);
    }
  }
  settings: CrispAnnotationsSettings = { ...DEFAULT_SETTINGS };
  private readonly appearanceDocuments = new Set<Document>();
  private ownLicenseCheck: Promise<LicenseVerifyResult | null> | null = null;
  private unloaded = false;
  private readonly marginLayout = new MarginLayoutManager(() => this.settings);
  private lastMarkdownLeaf: WorkspaceLeaf | null = null;
  private outlineRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private vaultAnnotationIndex: VaultAnnotationIndex | null = null;
  private vaultIndexReady = false;
  private vaultIndexBuild: Promise<void> | null = null;
  private readonly readingScrollDocuments = new Set<Document>();
  private readonly readingSyncFrames = new Map<Document, () => void>();
  private readonly readingSourceIndexes = new WeakMap<Editor, ReadingSourceIndex>();

  async onload(): Promise<void> {
    registerIcons();
    const stored: unknown = await this.loadData();
    await this.protectUnreadableData(stored);
    this.settings = normalizeSettings(stored);
    this.drafts = normalizeDrafts((stored as { drafts?: unknown } | null | undefined)?.drafts);
    onEntitlementChange(this, () => this.onEntitlementChanged());
    if (this.settings.licenseCode) {
      // Local signature check first so notes render unlocked at once; the device check follows.
      applyEntitlement(this, await verifyLicenseCode(this.settings.licenseCode, "crisp-annotations", true));
      this.ownLicenseCheck = verifyLicenseCode(this.settings.licenseCode, "crisp-annotations")
        .then((result) => {
          if (!this.unloaded) applyEntitlement(this, result);
          return result;
        }, () => null);
    }
    this.app.workspace.onLayoutReady(() => { void this.inheritSiblingLicense(); });
    this.vaultAnnotationIndex = new VaultAnnotationIndex(async (file) => {
      const vaultFile = this.app.vault.getFileByPath(file.path);
      if (!vaultFile) {
        throw new Error(`Markdown file is no longer available: ${file.path}`);
      }
      return this.app.vault.cachedRead(vaultFile);
    });
    this.applyAppearanceSettings();
    this.registerReadingScrollDocument(document);
    this.app.workspace.iterateAllLeaves((leaf) => {
      this.registerReadingScrollDocument(leaf.view.containerEl.ownerDocument);
    });
    this.registerEvent(this.app.workspace.on(
      "window-open",
      (_workspaceWindow, window) => {
        this.applyAppearanceSettingsToDocument(window.document);
        this.registerReadingScrollDocument(window.document);
      },
    ));
    this.registerEvent(this.app.workspace.on(
      "window-close",
      (_workspaceWindow, window) => {
        const closedDocument = window.document;
        this.appearanceDocuments.delete(closedDocument);
        this.readingScrollDocuments.delete(closedDocument);
        this.readingSyncFrames.get(closedDocument)?.();
        this.readingSyncFrames.delete(closedDocument);
      },
    ));

    this.registerMarkdownPostProcessor((element, context) => {
      if (!annotationsEntitled(this)) return;
      const sectionInfo = context.getSectionInfo(element);
      renderAnnotationsInElement(element, (wrapper) => {
        void this.editRenderedAnnotation(context.sourcePath, wrapper);
      });
      this.marginLayout.schedule(element);
      const leaf = this.findMarkdownLeaf(context.sourcePath, element);
      if (leaf) {
        const editor = (leaf.view as { editor?: Editor }).editor;
        if (editor && sectionInfo) {
          const sourceIndex = this.getReadingSourceIndex(editor);
          const sectionStart = sourceIndex.lineOffsets[sectionInfo.lineStart]
            ?? sourceIndex.source.length;
          const sectionEnd = sourceIndex.lineOffsets[sectionInfo.lineEnd + 1]
            ?? sourceIndex.source.length;
          const sectionAnnotations = sourceIndex.annotations.filter((annotation) => (
            annotation.from >= sectionStart && annotation.from < sectionEnd
          ));
          const wrappers = element.querySelectorAll<HTMLElement>(".crisp-ann");
          const unusedAnnotations = [...sectionAnnotations];
          for (const [index, wrapper] of Array.from(wrappers).entries()) {
            let annotation = wrappers.length === sectionAnnotations.length
              ? sectionAnnotations[index]
              : undefined;
            if (!annotation) {
              const target = wrapper.querySelector<HTMLElement>(
                ".crisp-ann__target",
              )?.textContent ?? "";
              const note = wrapper.querySelector<HTMLElement>(
                ".crisp-ann__label",
              )?.textContent ?? "";
              const matchingIndex = unusedAnnotations.findIndex((candidate) => (
                candidate.target === target && candidate.spec.note === note
              ));
              if (matchingIndex >= 0) {
                annotation = unusedAnnotations.splice(matchingIndex, 1)[0];
              }
            }
            if (annotation) {
              wrapper.dataset.crispAnnFrom = String(annotation.from);
            }
          }
        }
        this.scheduleReadingSync(leaf);
      }
    });
    this.registerEditorExtension(createAnnotationEditorExtension(
      () => annotationsEntitled(this) && this.settings.editorPreview,
    ));

    this.registerView(
      OUTLINE_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new CrispAnnotationsOutlineView(
        leaf,
        () => this.settings,
        () => { void this.ensureVaultIndex(); },
        (action, context) => { void this.handleOutlineAction(action, context); },
        () => findPulseMemoApi(this.app) !== null,
      ).bindEntitlement(this, () => this.openLicenseSettings()).bindDrafts(this.draftHost),
    );

    this.registerEvent(this.app.vault.on("create", (file) => {
      if (this.isMarkdownFile(file)) {
        void this.updateVaultIndexFile(file);
      }
    }));
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (this.isMarkdownFile(file)) {
        void this.updateVaultIndexFile(file);
      }
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (!this.vaultIndexReady || !this.vaultAnnotationIndex) {
        return;
      }
      this.vaultAnnotationIndex.remove(file.path);
      this.refreshVaultOutlineViews();
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      const renamed = renameDraftPath(this.drafts, oldPath, file.path);
      if (renamed !== this.drafts) {
        this.drafts = renamed;
        void this.persistDrafts().catch((error) => console.error("Crisp Annotations could not save drafts after a rename", error));
        this.rerenderOutlineViews();
      }
      if (!this.vaultIndexReady || !this.vaultAnnotationIndex) {
        return;
      }
      if (this.isMarkdownFile(file)) {
        this.vaultAnnotationIndex.rename(oldPath, this.toVaultMarkdownFile(file));
      } else {
        this.vaultAnnotationIndex.remove(oldPath);
      }
      this.refreshVaultOutlineViews();
    }));

    this.addCommand({
      id: "add-or-edit-annotation",
      name: t("Add or edit annotation (添加或编辑标注)", "Add or edit annotation"),
      editorCallback: (editor) => this.openAnnotationModal(editor),
    });
    this.addCommand({
      id: "remove-annotation",
      name: t("Remove annotation (删除标注)", "Remove annotation"),
      editorCallback: (editor) => this.removeAnnotation(editor),
    });
    this.addCommand({
      id: "open-annotation-outline",
      name: t("Open annotation center (打开标注中心)", "Open annotation center"),
      callback: () => this.openAnnotationOutline(),
    });
    this.addCommand({
      id: "add-quick-annotation",
      name: t("Quick annotation (快速标注)", "Quick annotation"),
      editorCallback: (editor) => this.openQuickAnnotationModal(editor),
    });
    this.addCommand({
      id: "export-annotations-summary",
      name: t("Export annotations summary to clipboard (导出标注汇总)", "Export annotations summary to clipboard"),
      // Read-only, so it also works from Reading view where editor commands are hidden.
      checkCallback: (checking) => {
        const context = this.getMarkdownContext(this.app.workspace.activeLeaf);
        if (!annotationsEntitled(this) || !context || context.leaf !== this.app.workspace.activeLeaf) {
          return false;
        }
        if (!checking) {
          this.exportAnnotationsSummary(context.source);
        }
        return true;
      },
    });
    this.addCommand({
      id: "move-selection-to-drafts",
      name: t("Move selection to drafts (移入草稿)", "Move selection to drafts"),
      editorCheckCallback: (checking, editor, context) => {
        if (!annotationsEntitled(this) || !editor.getSelection().trim() || !context.file) return false;
        if (!checking) void this.moveSelectionToDrafts(editor, context.file);
        return true;
      },
    });
    this.addCommand({
      id: "toggle-active-recall-mode",
      name: t("Toggle active recall / mask mode (切换批注遮罩自测模式)", "Toggle active recall / mask mode"),
      callback: () => {
        if (!requireEntitled(this, t("遮罩自测模式", "Active recall mask mode"))) return;
        void this.setRecallMode(!this.settings.recallMode, true);
      },
    });
    this.addCommand({
      id: "previous-annotation",
      name: t("Go to previous annotation (跳转到上一条标注)", "Go to previous annotation"),
      hotkeys: [{ modifiers: ["Mod", "Alt"], key: "ArrowUp" }],
      callback: () => this.navigateAdjacentAnnotation("previous"),
    });
    this.addCommand({
      id: "next-annotation",
      name: t("Go to next annotation (跳转到下一条标注)", "Go to next annotation"),
      hotkeys: [{ modifiers: ["Mod", "Alt"], key: "ArrowDown" }],
      callback: () => this.navigateAdjacentAnnotation("next"),
    });

    this.registerEvent(this.app.workspace.on("editor-menu", (menu, editor, info) => {
      if (!annotationsEntitled(this)) return;
      addAnnotationContextMenuItem(
        menu,
        editor,
        (activeEditor) => this.openAnnotationModal(activeEditor),
        (activeEditor) => this.removeAnnotation(activeEditor),
        (activeEditor) => this.toggleQuickHighlight(activeEditor),
      );
      const file = info.file;
      if (file && editor.getSelection().trim()) {
        menu.addItem((item) => item
          .setTitle(t(t("移入草稿", "Move to drafts"), "Move to drafts"))
          .setIcon("archive")
          .setSection("action")
          .onClick(() => { void this.moveSelectionToDrafts(editor, file); }));
      }
    }));

    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      this.cancelOutlineRefresh();
      const context = this.getMarkdownContext(leaf);
      if (context) {
        this.lastMarkdownLeaf = context.leaf;
        this.refreshOutlineViews(context.source, context.leaf);
        return;
      }
      this.refreshOutlineViews();
    }));

    // Opening another file inside the same tab does not change the active leaf.
    this.registerEvent(this.app.workspace.on("file-open", () => {
      this.cancelOutlineRefresh();
      this.outlineRefreshTimer = setTimeout(() => {
        this.outlineRefreshTimer = null;
        const context = this.getMarkdownContext(this.app.workspace.activeLeaf);
        if (context) {
          this.lastMarkdownLeaf = context.leaf;
          this.refreshOutlineViews(context.source, context.leaf);
        }
      }, 0);
    }));

    this.registerEvent(this.app.workspace.on("editor-change", (editor, info) => {
      const sourceLeaf = this.app.workspace.getLeavesOfType("markdown").find(
        (leaf) => leaf.view === info,
      ) ?? this.getMarkdownContext()?.leaf;
      if (sourceLeaf) {
        this.lastMarkdownLeaf = sourceLeaf;
      }
      const source = editor.getValue();
      const sourceFile = (sourceLeaf?.view as { file?: TFile } | undefined)?.file;
      if (sourceFile) {
        void this.updateVaultIndexFile(sourceFile, source);
      }
      this.cancelOutlineRefresh();
      this.outlineRefreshTimer = setTimeout(() => {
        this.outlineRefreshTimer = null;
        this.refreshOutlineViews(source, sourceLeaf);
      }, 200);
    }));

    this.addSettingTab(new CrispAnnotationsSettingTab(this));
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.applyAppearanceSettings();
    this.marginLayout.refreshAll();
    this.app.workspace.updateOptions();
  }

  onunload(): void {
    this.unloaded = true;
    this.cancelOutlineRefresh();
    this.marginLayout.destroy();
    for (const cancel of this.readingSyncFrames.values()) {
      cancel();
    }
    this.readingSyncFrames.clear();
    this.readingScrollDocuments.clear();
    for (const appearanceDocument of this.appearanceDocuments) {
      appearanceDocument.body.removeAttribute("data-crisp-ann-theme");
      appearanceDocument.body.removeAttribute("data-crisp-ann-recall");
      clearAnnotationFontSettings(appearanceDocument.body.style);
      clearArrowAppearanceSettings(appearanceDocument.body.style);
    }
    this.appearanceDocuments.clear();
  }

  /* ---------- drafts ---------- */

  private readonly draftHost: OutlineDraftHost = {
    list: (path) => {
      const adopted = adoptOrphanDrafts(this.drafts, path, (candidate) => Boolean(this.app.vault.getAbstractFileByPath(candidate)));
      if (adopted !== this.drafts) {
        this.drafts = adopted;
        void this.persistDrafts().catch((error) => console.error("Crisp Annotations could not save re-attached drafts", error));
      }
      return draftsFor(this.drafts, path);
    },
    act: (action, path, id) => { void this.handleDraftAction(action, path, id); },
  };

  /** Writes data.json and reads it back; throws when the drafts did not reach disk. */
  private async persistDrafts(): Promise<void> {
    await this.saveData(this.settings);
    await verifyDataWrite(this.app.vault.adapter, `${this.manifest.dir}/data.json`, this.withDrafts(this.settings));
  }

  private rerenderOutlineViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(OUTLINE_VIEW_TYPE)) {
      if (leaf.view instanceof CrispAnnotationsOutlineView) leaf.view.rerender();
    }
  }

  /** Saves the selection as a draft first; the note is changed only once the draft is on disk. */
  private async moveSelectionToDrafts(editor: Editor, file: { path: string }): Promise<boolean> {
    if (!requireEntitled(this, t("草稿", "Drafts"))) return false;
    const text = editor.getSelection();
    if (!text.trim()) {
      new Notice(t("请先选中要移入草稿的文字。", "Select the text to move to drafts first."));
      return false;
    }
    const from = editor.getCursor("from");
    const to = editor.getCursor("to");
    const before = editor.getValue();
    const previous = this.drafts;
    this.drafts = addDraft(this.drafts, file.path, { id: newDraftId(), text, createdAt: Date.now() });
    try {
      await this.persistDrafts();
    } catch (error) {
      this.drafts = previous;
      console.error("Crisp Annotations could not save the draft", error);
      new Notice(t("草稿没能保存，正文没有改动。", "Couldn't save the draft. The note is unchanged."));
      return false;
    }
    this.rerenderOutlineViews();
    if (editor.getValue() !== before) {
      new Notice(t("保存草稿时正文有改动，这段原文没有删除，草稿已保存。", "The note changed while saving the draft. The original text wasn't removed, and the draft was saved."));
      return false;
    }
    // One edit, so a single undo restores the paragraph together with its surrounding line breaks.
    const range = draftCutRange(before, editor.posToOffset(from), editor.posToOffset(to));
    editor.replaceRange("", editor.offsetToPos(range.from), editor.offsetToPos(range.to));
    new Notice(t("已移入草稿", "Moved to drafts"));
    return true;
  }

  private async handleDraftAction(action: DraftAction, path: string, id: string): Promise<void> {
    const draft = draftsFor(this.drafts, path).find((candidate) => candidate.id === id);
    if (!draft) return;
    if (action === "copy") {
      await navigator.clipboard.writeText(draft.text);
      new Notice(t("已复制草稿", "Draft copied"));
      return;
    }
    if (action === "insert") {
      const leaves = this.app.workspace.getLeavesOfType("markdown");
      const leaf = [this.lastMarkdownLeaf, ...leaves].find((candidate) => (
        candidate && leaves.includes(candidate)
        && (candidate.view as { file?: { path?: string } }).file?.path === path
      ));
      const editor = (leaf?.view as { editor?: Editor } | undefined)?.editor;
      if (!editor) {
        new Notice(t("先打开这篇笔记，再插回草稿。", "Open this note first, then insert the draft."));
        return;
      }
      editor.replaceSelection(draft.text);
      editor.focus?.();
    }
    const previous = this.drafts;
    this.drafts = removeDraft(this.drafts, path, id);
    try {
      await this.persistDrafts();
    } catch (error) {
      this.drafts = previous;
      console.error("Crisp Annotations could not save drafts", error);
      new Notice(action === "insert" ? t("已插回正文，但草稿没能从列表移除。", "Inserted into the note, but the draft couldn't be removed from the list.") : t(t("草稿没能删除，请稍后再试。", "Couldn't delete the draft. Try again later."), "Couldn't delete the draft. Try again later."));
    }
    this.rerenderOutlineViews();
  }

  // Sync tools (iCloud, Obsidian Sync) replaced data.json: take the drafts written on the other device.
  async onExternalSettingsChange(): Promise<void> {
    const stored: unknown = await this.loadData();
    if (!stored || typeof stored !== "object") return;
    this.drafts = normalizeDrafts((stored as { drafts?: unknown }).drafts);
    this.rerenderOutlineViews();
  }

  private cancelOutlineRefresh(): void {
    if (this.outlineRefreshTimer === null) {
      return;
    }
    clearTimeout(this.outlineRefreshTimer);
    this.outlineRefreshTimer = null;
  }

  applyAppearanceSettings(): void {
    this.applyAppearanceSettingsToDocument(document);
    this.app.workspace.iterateAllLeaves((leaf) => {
      this.applyAppearanceSettingsToDocument(leaf.view.containerEl.ownerDocument);
    });
  }

  private applyAppearanceSettingsToDocument(appearanceDocument: Document): void {
    this.appearanceDocuments.add(appearanceDocument);
    appearanceDocument.body.setAttribute("data-crisp-ann-theme", this.settings.colorTheme);
    appearanceDocument.body.setAttribute(
      "data-crisp-ann-recall",
      String(this.settings.recallMode),
    );
    applyAnnotationFontSettings(appearanceDocument.body.style, this.settings);
    applyArrowAppearanceSettings(appearanceDocument.body.style, this.settings);
  }

  async setRecallMode(enabled: boolean, announce = false): Promise<void> {
    this.settings.recallMode = enabled;
    this.applyAppearanceSettings();
    for (const appearanceDocument of this.appearanceDocuments) {
      appearanceDocument.body.setAttribute(
        "data-crisp-ann-recall",
        String(enabled),
      );
      resetAnnotationMaskState(appearanceDocument, enabled);
    }
    await this.saveData(this.settings);
    this.marginLayout.refreshAll();
    this.app.workspace.updateOptions();
    if (announce) {
      new Notice(enabled
        ? t("💡 Crisp Annotations: 已开启自测遮罩模式（点击批注揭晓）", "💡 Crisp Annotations: active recall mask mode on (click an annotation to reveal)")
        : t("👁️ Crisp Annotations: 已退出自测遮罩模式（显示所有批注）", "👁️ Crisp Annotations: active recall mask mode off (all annotations shown)"));
    }
  }

  private registerReadingScrollDocument(readingDocument: Document): void {
    if (this.readingScrollDocuments.has(readingDocument)) {
      return;
    }
    this.readingScrollDocuments.add(readingDocument);
    this.registerDomEvent(readingDocument, "scroll", (event) => {
      const target = event.target && "nodeType" in event.target
        ? event.target as Node
        : null;
      const leaf = this.app.workspace.getLeavesOfType("markdown").find((candidate) => {
        const container = candidate.view.containerEl;
        return container.ownerDocument === readingDocument
          && (!target || target === readingDocument || container.contains(target));
      }) ?? this.findMarkdownLeaf(undefined, undefined, readingDocument);
      if (leaf) {
        this.scheduleReadingSync(leaf);
      }
    }, true);
  }

  private getReadingSourceIndex(editor: Editor): ReadingSourceIndex {
    const source = editor.getValue();
    const cached = this.readingSourceIndexes.get(editor);
    if (cached?.source === source) {
      return cached;
    }
    const lineOffsets = [0];
    for (let offset = source.indexOf("\n"); offset !== -1; offset = source.indexOf(
      "\n",
      offset + 1,
    )) {
      lineOffsets.push(offset + 1);
    }
    const sourceIndex = {
      annotations: findAnnotations(source),
      lineOffsets,
      source,
    };
    this.readingSourceIndexes.set(editor, sourceIndex);
    return sourceIndex;
  }

  private findMarkdownLeaf(
    filePath?: string,
    element?: HTMLElement,
    ownerDocument?: Document,
  ): WorkspaceLeaf | null {
    const leaves = this.app.workspace.getLeavesOfType("markdown");
    const containingLeaf = element
      ? leaves.find((leaf) => leaf.view.containerEl.contains(element))
      : null;
    if (containingLeaf) {
      return containingLeaf;
    }
    if (filePath) {
      const fileLeaf = leaves.find((leaf) => (
        (leaf.view as { file?: { path?: string } }).file?.path === filePath
        && (!ownerDocument || leaf.view.containerEl.ownerDocument === ownerDocument)
      ));
      if (fileLeaf) {
        return fileLeaf;
      }
    }
    const activeLeaf = this.app.workspace.activeLeaf;
    if (
      activeLeaf
      && leaves.includes(activeLeaf)
      && (!ownerDocument || activeLeaf.view.containerEl.ownerDocument === ownerDocument)
    ) {
      return activeLeaf;
    }
    return leaves.find((leaf) => (
      !ownerDocument || leaf.view.containerEl.ownerDocument === ownerDocument
    )) ?? null;
  }

  private scheduleReadingSync(leaf: WorkspaceLeaf): void {
    const readingDocument = leaf.view.containerEl.ownerDocument;
    const readingWindow = readingDocument.defaultView;
    if (!readingWindow || this.readingSyncFrames.has(readingDocument)) {
      return;
    }
    // 1.10.1：阅读模式滚动时会边滚边渲染段落，在动画帧里量位置会强制重排；
    // 等这一帧排版画完（下一个宏任务）再量，读到的是现成的布局。
    let timer: number | null = null;
    const frame = readingWindow.requestAnimationFrame(() => {
      timer = readingWindow.setTimeout(() => {
        this.readingSyncFrames.delete(readingDocument);
        this.syncActiveAnnotationFromReading(leaf);
      }, 0);
    });
    this.readingSyncFrames.set(readingDocument, () => {
      readingWindow.cancelAnimationFrame(frame);
      if (timer !== null) readingWindow.clearTimeout(timer);
    });
  }

  private syncActiveAnnotationFromReading(leaf: WorkspaceLeaf): void {
    const view = leaf.view as {
      containerEl: HTMLElement;
      editor?: Editor;
      file?: { path?: string };
    };
    // 结果只用来高亮标注面板的当前条目：没开面板就不量
    const outlines = this.app.workspace.getLeavesOfType(OUTLINE_VIEW_TYPE)
      .map((outlineLeaf) => outlineLeaf.view)
      .filter((outline): outline is CrispAnnotationsOutlineView => (
        outline instanceof CrispAnnotationsOutlineView
      ));
    if (outlines.length === 0) {
      return;
    }
    const preview = view.containerEl.querySelector<HTMLElement>(
      ".markdown-preview-view",
    );
    const filePath = view.file?.path;
    if (!preview || !view.editor || !filePath) {
      this.clearActiveOutlineAnnotation();
      return;
    }
    const wrappers = Array.from(preview.querySelectorAll<HTMLElement>(
      ".crisp-ann",
    ));
    if (wrappers.length === 0) {
      this.clearActiveOutlineAnnotation();
      return;
    }
    const viewportRect = preview.getBoundingClientRect();
    const viewportTop = viewportRect.top;
    const viewportBottom = viewportRect.bottom > viewportRect.top
      ? viewportRect.bottom
      : viewportTop + preview.clientHeight;
    const index = findClosestVisibleAnnotationIndex(
      wrappers.map((wrapper) => wrapper.getBoundingClientRect()),
      viewportTop,
      viewportBottom,
    );
    const annotations = this.getReadingSourceIndex(view.editor).annotations;
    const activeWrapper = index === null ? null : wrappers[index];
    const activeFrom = activeWrapper?.dataset.crispAnnFrom;
    const annotation = activeFrom !== undefined
      ? annotations.find((candidate) => candidate.from === Number(activeFrom)) ?? null
      : index !== null && wrappers.length === annotations.length
        ? annotations[index] ?? null
        : null;
    for (const outline of outlines) {
      if (annotation) {
        outline.setActiveAnnotation(filePath, annotation.from);
      } else {
        outline.clearActiveAnnotation();
      }
    }
  }

  private clearActiveOutlineAnnotation(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(OUTLINE_VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof CrispAnnotationsOutlineView) {
        view.clearActiveAnnotation();
      }
    }
  }

  ensureLicenseActivated(): Promise<boolean> {
    return Promise.resolve(requireEntitled(this, t("标注", "Annotations")));
  }

  /** Verifies the saved code online and applies the result; used by the settings tab. */
  async activateLicense(): Promise<LicenseVerifyResult> {
    const code = normalizeLicenseCode(this.settings.licenseCode);
    if (code !== this.settings.licenseCode) {
      this.settings.licenseCode = code;
      await this.saveSettings();
    }
    const result = await verifyLicenseCode(code, "crisp-annotations");
    applyEntitlement(this, result);
    return result;
  }

  /**
   * Once after layout: when this plugin has no working code, take the first one a sibling Crisp
   * plugin holds that also passes the online check. It goes through the same verify + gate as a typed code.
   */
  private async inheritSiblingLicense(): Promise<void> {
    const own = await this.ownLicenseCheck;
    if (this.unloaded || own?.valid) return;
    await inheritSiblingLicense(this.app, {
      currentCode: () => this.settings.licenseCode,
      aborted: () => this.unloaded,
      accept: async (code, result) => {
        this.settings.licenseCode = code;
        await this.saveSettings();
        applyEntitlement(this, result);
      },
    });
  }

  openLicenseSettings(): void {
    const setting = (this.app as unknown as { setting?: { open?(): void; openTabById?(id: string): void } }).setting;
    setting?.open?.();
    setting?.openTabById?.(this.manifest?.id ?? "crisp-annotations");
  }

  // Locking or unlocking re-renders everything this plugin draws.
  private onEntitlementChanged(): void {
    this.app.workspace.updateOptions();
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      (leaf.view as { previewMode?: { rerender?(full?: boolean): void } }).previewMode?.rerender?.(true);
    }
    this.marginLayout.refreshAll();
    for (const leaf of this.app.workspace.getLeavesOfType(OUTLINE_VIEW_TYPE)) {
      if (leaf.view instanceof CrispAnnotationsOutlineView) leaf.view.rerender();
    }
    this.refreshOutlineViews();
  }

  // Modal coordinates are only valid for the document snapshot that opened it.
  private annotationWriteGuard(editor: Editor, source: string): () => boolean {
    const leaf = this.app.workspace.getLeavesOfType("markdown").find((candidate) => (
      (candidate.view as { editor?: Editor }).editor === editor
    ));
    const filePath = (leaf?.view as { file?: TFile } | undefined)?.file?.path;
    return () => {
      const current = leaf?.view as { editor?: Editor; file?: TFile } | undefined;
      return editor.getValue() === source && (!leaf || (
        current?.editor === editor && current?.file?.path === filePath
      ));
    };
  }

  private async openAnnotationModal(editor: Editor): Promise<void> {
    if (!requireEntitled(this, t("添加或编辑标注", "Adding or editing annotations"))) return;
    const source = editor.getValue();
    const cursorOffset = editor.posToOffset(editor.getCursor());
    const existing = findAnnotationAt(source, cursorOffset);
    const rawTarget = existing?.target ?? editor.getSelection();
    if (!rawTarget) {
      new Notice(t("请先选中文字，或将光标放在标注内。", "Select some text, or place the cursor inside an annotation."));
      return;
    }
    const { target, leadingTrim, trailingTrim } = normalizeAnnotationTarget(rawTarget);
    if (!target) {
      new Notice(t("请先选中文字，或将光标放在标注内。", "Select some text, or place the cursor inside an annotation."));
      return;
    }
    const validation = validateAnnotationTarget(target);
    if (!validation.valid) {
      new Notice(validation.error ?? "Invalid annotation target.");
      return;
    }

    const useLastChoice = this.settings.rememberLastChoice && !existing;
    const initial: AnnotationSpec = existing?.spec ?? {
      note: "",
      place: useLastChoice ? this.settings.lastUsedPlace : this.settings.defaultPlace,
      color: useLastChoice ? this.settings.lastUsedColor : this.settings.defaultColor,
      mark: useLastChoice ? this.settings.lastUsedMark : this.settings.defaultMark,
    };
    const from = existing
      ? editor.offsetToPos(existing.from)
      : editor.getCursor("from");
    const to = existing
      ? editor.offsetToPos(existing.to)
      : editor.getCursor("to");
    const trimmedFrom = editor.offsetToPos(editor.posToOffset(from) + leadingTrim);
    const trimmedTo = editor.offsetToPos(editor.posToOffset(to) - trailingTrim);

    const canWrite = this.annotationWriteGuard(editor, source);
    const Dialog = this.settings.dialogStyle === "simple" ? SimpleAnnotationModal : AnnotationModal;
    new Dialog(
      this.app,
      initial,
      Boolean(existing),
      this.settings,
      () => {
        const settings = (this.app as { setting?: { open(): void; openTabById(id: string): void } }).setting;
        settings?.open();
        settings?.openTabById(this.manifest.id);
      },
      (spec) => {
        if (!canWrite()) return false;
        editor.replaceRange(serializeAnnotation(target, spec), trimmedFrom, trimmedTo);
        void this.saveSettings();
      },
      target,
    ).open();
  }

  private async openAnnotationOutline(): Promise<void> {
    if (annotationsEntitled(this)) await this.ensureVaultIndex();
    const context = this.getMarkdownContext();
    if (context) {
      this.lastMarkdownLeaf = context.leaf;
    }
    const leaves = this.app.workspace.getLeavesOfType(OUTLINE_VIEW_TYPE);
    if (leaves.length > 0) {
      const view = leaves[0].view;
      if (view instanceof CrispAnnotationsOutlineView) view.bindEntitlement(this, () => this.openLicenseSettings()).bindDrafts(this.draftHost);
      if (view instanceof CrispAnnotationsOutlineView && context) {
        view.refresh(context.source, context.leaf);
      }
      if (view instanceof CrispAnnotationsOutlineView) {
        view.refreshVault(this.vaultAnnotationIndex?.getEntries() ?? []);
      }
      this.app.workspace.revealLeaf(leaves[0]);
      return;
    }
    const leaf = this.app.workspace.getRightLeaf(false);
    if (leaf) {
      await leaf.setViewState({
        type: OUTLINE_VIEW_TYPE,
        active: true,
      });
      const view = leaf.view;
      if (view instanceof CrispAnnotationsOutlineView) view.bindEntitlement(this, () => this.openLicenseSettings()).bindDrafts(this.draftHost);
      if (view instanceof CrispAnnotationsOutlineView && context) {
        view.refresh(context.source, context.leaf);
      }
      if (view instanceof CrispAnnotationsOutlineView) {
        view.refreshVault(this.vaultAnnotationIndex?.getEntries() ?? []);
      }
      this.app.workspace.revealLeaf(leaf);
    }
  }

  private isMarkdownFile(file: { path: string }): file is TFile {
    return (file as { extension?: string }).extension === "md";
  }

  private toVaultMarkdownFile(file: TFile): VaultMarkdownFile {
    return {
      path: file.path,
      name: file.name,
      basename: file.basename,
    };
  }

  private async ensureVaultIndex(): Promise<void> {
    if (this.vaultIndexReady) {
      this.refreshVaultOutlineViews();
      return;
    }
    if (!this.vaultAnnotationIndex) {
      return;
    }
    if (!this.vaultIndexBuild) {
      this.setVaultOutlineLoading(true);
      this.vaultIndexBuild = this.vaultAnnotationIndex
        .rebuild(this.app.vault.getMarkdownFiles().map((file) => (
          this.toVaultMarkdownFile(file)
        )))
        .then(async () => {
          if (!this.vaultAnnotationIndex) {
            return;
          }
          await Promise.all(this.app.workspace.getLeavesOfType("markdown").map(
            async (leaf) => {
              const view = leaf.view as {
                file?: TFile;
                editor?: { getValue(): string };
              };
              if (!view.file || !view.editor) {
                return;
              }
              await this.vaultAnnotationIndex?.update(
                this.toVaultMarkdownFile(view.file),
                view.editor.getValue(),
              );
            },
          ));
        })
        .then(() => {
          this.vaultIndexReady = true;
          this.refreshVaultOutlineViews();
        })
        .finally(() => {
          this.vaultIndexBuild = null;
          this.setVaultOutlineLoading(false);
        });
    }
    await this.vaultIndexBuild;
  }

  private async updateVaultIndexFile(file: TFile, source?: string): Promise<void> {
    if (!this.vaultIndexReady || !this.vaultAnnotationIndex) {
      return;
    }
    try {
      await this.vaultAnnotationIndex.update(this.toVaultMarkdownFile(file), source);
    } catch {
      return;
    }
    this.refreshVaultOutlineViews();
  }

  private refreshVaultOutlineViews(): void {
    const entries = this.vaultAnnotationIndex?.getEntries() ?? [];
    for (const leaf of this.app.workspace.getLeavesOfType(OUTLINE_VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof CrispAnnotationsOutlineView) {
        view.refreshVault(entries);
      }
    }
  }

  private async editRenderedAnnotation(
    filePath: string,
    wrapper: HTMLElement,
  ): Promise<void> {
    if (!requireEntitled(this, t("编辑标注", "Editing annotations"))) return;
    const leaf = this.findMarkdownLeaf(filePath, wrapper);
    const editor = (leaf?.view as { editor?: Editor } | undefined)?.editor;
    if (!leaf || !editor) {
      new Notice(t("无法打开这条标注所在的文档。", "Couldn't open the document that contains this annotation."));
      return;
    }
    const annotations = this.getReadingSourceIndex(editor).annotations;
    let reference: ReturnType<typeof findAnnotations>[number] | undefined;
    const storedFrom = wrapper.dataset.crispAnnFrom;
    if (storedFrom !== undefined) {
      reference = annotations.find((annotation) => (
        annotation.from === Number(storedFrom)
      ));
    }
    const wrappers = Array.from(leaf.view.containerEl.querySelectorAll<HTMLElement>(
      ".markdown-preview-view .crisp-ann",
    ));
    const wrapperIndex = wrappers.indexOf(wrapper);
    if (!reference && wrapperIndex >= 0 && wrappers.length === annotations.length) {
      reference = annotations[wrapperIndex];
    } else if (!reference) {
      const target = wrapper.querySelector<HTMLElement>(
        ".crisp-ann__target",
      )?.textContent ?? "";
      const note = wrapper.querySelector<HTMLElement>(
        ".crisp-ann__label",
      )?.textContent ?? "";
      const matches = annotations.filter((annotation) => (
        annotation.target === target && annotation.spec.note === note
      ));
      reference = matches.length === 1 ? matches[0] : undefined;
    }
    if (!reference) {
      new Notice(t("无法准确定位这条标注，请从标注中心重试。", "Couldn't locate this annotation. Try again from the annotation center."));
      return;
    }
    await this.handleOutlineAction("edit", {
      annotation: reference,
      filePath,
      sourceLeaf: leaf,
    });
  }

  private async handleOutlineAction(
    action: OutlineAnnotationAction,
    context: OutlineAnnotationContext,
  ): Promise<void> {
    if (!requireEntitled(this, t("标注操作", "Annotation actions"))) return;
    if (action === "copy") {
      const text = `${context.annotation.target}\n${context.annotation.spec.note}`;
      try {
        await navigator.clipboard.writeText(text);
        new Notice(t("已复制标注内容。", "Annotation copied."));
      } catch {
        new Notice(t("复制标注内容失败。", "Couldn't copy the annotation."));
      }
      return;
    }
    if (action === "pulse") {
      await this.sendOutlineAnnotationToPulse(context);
      return;
    }

    const editorContext = await this.getOutlineEditorContext(
      context,
      action === "edit",
    );
    if (action === "edit") {
      if (!editorContext) {
        new Notice(t("无法打开这条标注所在的文档。", "Couldn't open the document that contains this annotation."));
        return;
      }
      const annotation = findReferencedAnnotation(
        editorContext.editor.getValue(),
        context.annotation,
      );
      if (!annotation) {
        new Notice(t("标注内容已经变化，请刷新标注中心后重试。", "The annotation has changed. Refresh the annotation center and try again."));
        return;
      }
      editorContext.editor.setCursor(
        editorContext.editor.offsetToPos(annotation.targetFrom),
      );
      await this.openAnnotationModal(editorContext.editor);
      return;
    }

    if (editorContext) {
      const source = editorContext.editor.getValue();
      const annotation = findReferencedAnnotation(source, context.annotation);
      if (!annotation) {
        new Notice(t("标注内容已经变化，请刷新标注中心后重试。", "The annotation has changed. Refresh the annotation center and try again."));
        return;
      }
      const replacement = action === "remove"
        ? annotation.spec.mark
          ? `==${annotation.target}==`
          : annotation.target
        : serializeAnnotation(annotation.target, {
          ...annotation.spec,
          mark: !annotation.spec.mark,
        });
      editorContext.editor.replaceRange(
        replacement,
        editorContext.editor.offsetToPos(annotation.from),
        editorContext.editor.offsetToPos(annotation.to),
      );
      const updatedSource = editorContext.editor.getValue();
      this.refreshOutlineViews(updatedSource, editorContext.leaf);
      const file = (editorContext.leaf.view as { file?: TFile }).file;
      if (file) {
        void this.updateVaultIndexFile(file, updatedSource);
      }
      return;
    }

    const file = context.filePath
      ? this.app.vault.getFileByPath(context.filePath)
      : null;
    if (!file) {
      new Notice(t("无法找到这条标注所在的文档。", "Couldn't find the document that contains this annotation."));
      return;
    }
    let changed = false;
    await this.app.vault.process(file, (source) => {
      const transformed = transformReferencedAnnotation(
        source,
        context.annotation,
        action,
      );
      if (transformed === null) {
        return source;
      }
      changed = true;
      return transformed;
    });
    if (!changed) {
      new Notice(t("标注内容已经变化，请刷新标注中心后重试。", "The annotation has changed. Refresh the annotation center and try again."));
    }
  }

  /** 记为 Pulse 速记：按当前内容重新定位标注，再交给 Pulse 去重。 */
  private async sendOutlineAnnotationToPulse(context: OutlineAnnotationContext): Promise<void> {
    const file = context.filePath ? this.app.vault.getFileByPath(context.filePath) : null;
    if (!file) {
      new Notice(t("无法找到这条标注所在的文档。", "Couldn't find the document that contains this annotation."));
      return;
    }
    try {
      // 阅读模式下编辑器内容不跟随外部修改（如同步），只在编辑模式下用编辑器里未保存的内容
      const editorContext = await this.getOutlineEditorContext(context, false);
      const editing = (editorContext?.leaf.view as { getMode?: () => string } | undefined)?.getMode?.() === "source";
      const source = editing && editorContext ? editorContext.editor.getValue() : await this.app.vault.read(file);
      const result = await sendAnnotationToPulse(this.app, {
        path: file.path,
        source,
        reference: context.annotation,
        headings: this.app.metadataCache.getFileCache(file)?.headings ?? null,
      });
      if (result.status === "created") {
        new Notice(t("已记为 Pulse 速记。", "Saved as a Pulse memo."));
        return;
      }
      new Notice(result.changed
        ? t("这条标注已记过；标注之后改过，原速记没有更新。", "This annotation was already saved. It changed afterwards, and the original memo wasn't updated.")
        : t("这条标注已记过，已打开原速记。", "This annotation was already saved. Opened the original memo."));
      await findPulseMemoApi(this.app)?.revealMemo(result.memo);
    } catch (error) {
      new Notice(t(`记为想法失败：${error instanceof Error ? error.message : String(error)}`, `Couldn't save as memo: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  private async getOutlineEditorContext(
    context: OutlineAnnotationContext,
    openIfNeeded: boolean,
  ): Promise<{ editor: Editor; leaf: WorkspaceLeaf } | null> {
    const sourceEditor = (context.sourceLeaf?.view as { editor?: Editor } | undefined)?.editor;
    const sourcePath = (context.sourceLeaf?.view as { file?: TFile } | undefined)?.file?.path;
    if (context.sourceLeaf && sourceEditor && (!context.filePath || sourcePath === context.filePath)) {
      return { editor: sourceEditor, leaf: context.sourceLeaf };
    }
    if (!context.filePath) {
      return null;
    }
    let leaf = this.app.workspace.getLeavesOfType("markdown").find((candidate) => (
      (candidate.view as { file?: { path?: string } }).file?.path === context.filePath
    ));
    if (!leaf && openIfNeeded) {
      const file = this.app.vault.getFileByPath(context.filePath);
      if (!file) {
        return null;
      }
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.openFile(file, { active: true });
    }
    const editor = (leaf?.view as { editor?: Editor } | undefined)?.editor;
    return leaf && editor ? { editor, leaf } : null;
  }

  private setVaultOutlineLoading(loading: boolean): void {
    for (const leaf of this.app.workspace.getLeavesOfType(OUTLINE_VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof CrispAnnotationsOutlineView) {
        view.setVaultLoading(loading);
      }
    }
  }

  private navigateAdjacentAnnotation(
    direction: AnnotationNavigationDirection,
  ): void {
    if (!requireEntitled(this, t("标注跳转", "Annotation navigation"))) return;
    const context = this.getMarkdownContext();
    if (!context) {
      new Notice(t("请先打开一篇 Markdown 文档。", "Open a Markdown document first."));
      return;
    }
    const view = context.leaf.view as {
      file?: TFile;
      getMode?(): string;
      currentMode?: {
        applyScroll?(
          line: number,
          options?: { center?: boolean; highlight?: boolean },
        ): boolean;
      };
      editor?: Editor;
    };
    const editor = view.editor;
    if (!editor) {
      return;
    }
    const cursorOffset = editor.posToOffset(editor.getCursor());
    const annotation = findAdjacentAnnotation(
      findAnnotations(context.source),
      cursorOffset,
      direction,
    );
    if (!annotation) {
      new Notice(t("当前文档没有标注。", "This document has no annotations."));
      return;
    }
    const from = editor.offsetToPos(annotation.targetFrom);
    const to = editor.offsetToPos(annotation.targetTo);
    editor.setCursor(from);
    this.app.workspace.setActiveLeaf(context.leaf, { focus: true });
    void this.app.workspace.revealLeaf(context.leaf);
    if (
      view.getMode?.() === "preview"
      && view.currentMode?.applyScroll?.(from.line, {
        center: true,
        highlight: true,
      })
    ) {
      return;
    }
    editor.scrollIntoView({ from, to }, true);
  }

  private getMarkdownContext(preferredLeaf?: WorkspaceLeaf | null): {
    leaf: WorkspaceLeaf;
    source: string;
  } | null {
    const markdownLeaves = this.app.workspace.getLeavesOfType("markdown");
    const candidates = [
      preferredLeaf,
      this.app.workspace.activeLeaf,
      this.lastMarkdownLeaf,
      ...markdownLeaves,
    ];
    for (const leaf of candidates) {
      if (!leaf || !markdownLeaves.includes(leaf)) {
        continue;
      }
      const editor = (leaf.view as { editor?: { getValue(): string } } | null)?.editor;
      if (editor) {
        return { leaf, source: editor.getValue() };
      }
    }
    return null;
  }

  private refreshOutlineViews(
    source?: string,
    sourceLeaf?: WorkspaceLeaf | null,
  ): void {
    const context = source === undefined
      ? this.getMarkdownContext(sourceLeaf)
      : {
        source,
        leaf: sourceLeaf ?? this.getMarkdownContext()?.leaf ?? null,
      };
    if (!context) {
      return;
    }
    for (const leaf of this.app.workspace.getLeavesOfType(OUTLINE_VIEW_TYPE)) {
      const view = leaf.view;
      if (view instanceof CrispAnnotationsOutlineView) {
        view.bindEntitlement(this, () => this.openLicenseSettings()).bindDrafts(this.draftHost);
        view.refresh(context.source, context.leaf);
      }
    }
  }

  private async openQuickAnnotationModal(editor: Editor): Promise<void> {
    if (!requireEntitled(this, t("快速标注", "Quick annotation"))) return;
    const source = editor.getValue();
    const cursorOffset = editor.posToOffset(editor.getCursor());
    const existing = findAnnotationAt(source, cursorOffset);
    const rawTarget = existing?.target ?? editor.getSelection();
    if (!rawTarget) {
      new Notice(t("请先选中文字，或将光标放在标注内。", "Select some text, or place the cursor inside an annotation."));
      return;
    }
    const { target, leadingTrim, trailingTrim } = normalizeAnnotationTarget(rawTarget);
    if (!target) {
      new Notice(t("请先选中文字，或将光标放在标注内。", "Select some text, or place the cursor inside an annotation."));
      return;
    }
    const validation = validateAnnotationTarget(target);
    if (!validation.valid) {
      new Notice(validation.error ?? "Invalid annotation target.");
      return;
    }

    const spec: AnnotationSpec = {
      note: existing?.spec.note ?? "",
      place: existing?.spec.place
        ?? (this.settings.rememberLastChoice ? this.settings.lastUsedPlace : this.settings.defaultPlace),
      color: existing?.spec.color
        ?? (this.settings.rememberLastChoice ? this.settings.lastUsedColor : this.settings.defaultColor),
      mark: existing?.spec.mark
        ?? (this.settings.rememberLastChoice ? this.settings.lastUsedMark : this.settings.defaultMark),
    };
    const from = existing
      ? editor.offsetToPos(existing.from)
      : editor.getCursor("from");
    const to = existing
      ? editor.offsetToPos(existing.to)
      : editor.getCursor("to");
    const trimmedFrom = editor.offsetToPos(editor.posToOffset(from) + leadingTrim);
    const trimmedTo = editor.offsetToPos(editor.posToOffset(to) - trailingTrim);

    const canWrite = this.annotationWriteGuard(editor, source);
    new QuickAnnotationModal(
      this.app,
      target,
      spec,
      (finalSpec) => {
        if (!canWrite()) return false;
        editor.replaceRange(serializeAnnotation(target, finalSpec), trimmedFrom, trimmedTo);
        if (this.settings.rememberLastChoice) {
          this.settings.lastUsedPlace = finalSpec.place;
          this.settings.lastUsedColor = finalSpec.color;
          this.settings.lastUsedMark = finalSpec.mark;
          void this.saveSettings();
        }
      },
    ).open();
  }

  private removeAnnotation(editor: Editor): void {
    if (!requireEntitled(this, t("删除标注", "Removing annotations"))) return;
    const source = editor.getValue();
    const cursorOffset = editor.posToOffset(editor.getCursor());
    const existing = findAnnotationAt(source, cursorOffset);
    if (!existing) {
      new Notice(t("请将光标放在标注内以删除它。", "Place the cursor inside an annotation to remove it."));
      return;
    }
    const replacement = existing.spec.mark
      ? `==${existing.target}==`
      : existing.target;
    editor.replaceRange(
      replacement,
      editor.offsetToPos(existing.from),
      editor.offsetToPos(existing.to),
    );
  }

  private toggleQuickHighlight(editor: Editor): void {
    if (!requireEntitled(this, t("高亮切换", "Highlight toggle"))) return;
    const source = editor.getValue();
    const cursorOffset = editor.posToOffset(editor.getCursor());
    const existing = findAnnotationAt(source, cursorOffset);
    if (!existing) {
      return;
    }
    const spec: AnnotationSpec = {
      ...existing.spec,
      mark: !existing.spec.mark,
    };
    const from = editor.offsetToPos(existing.from);
    const to = editor.offsetToPos(existing.to);
    editor.replaceRange(serializeAnnotation(existing.target, spec), from, to);
    if (this.settings.rememberLastChoice) {
      this.settings.lastUsedMark = spec.mark;
      void this.saveSettings();
    }
  }

  private exportAnnotationsSummary(source: string): void {
    const matches = findAnnotations(source);
    if (matches.length === 0) {
      new Notice(t("当前文档中没有 Crisp 标注。", "This document has no Crisp annotations."));
      return;
    }
    const text = formatAnnotationsSummary(matches);
    void navigator.clipboard.writeText(text).then(
      () => new Notice(t(`已复制 ${matches.length} 条标注到剪贴板！`, `Copied ${matches.length} annotation(s) to the clipboard.`)),
      () => new Notice(t("复制标注到剪贴板失败。", "Couldn't copy the annotations to the clipboard.")),
    );
  }
}

class CrispAnnotationsSettingTab extends PluginSettingTab {
  constructor(private readonly plugin: CrispAnnotationsPlugin) {
    super(plugin.app, plugin);
  }

  display(): void {
    this.containerEl.empty();
    const brandHeader = this.containerEl.createDiv({ cls: "crisp-brand-header" });
    setIcon(brandHeader.createDiv({ cls: "crisp-brand-logo" }), CRISP_ANNOTATION_ICON_NAME);
    brandHeader.createEl("h2", { text: "Crisp Annotations" });
    this.containerEl.createEl("p", { text: t("重点划下来，想法写旁边", "Mark the point, write the thought beside it"), cls: "crisp-brand-slogan" });
    let customColorPicker: ColorComponent | null = null;
    let customColorInput: TextComponent | null = null;
    let customFontSetting: Setting | null = null;
    let curveSetting: Setting | null = null;
    let marginWidthSetting: Setting | null = null;

    const createGroup = (
      title: string,
      description: string,
      open = false,
    ): HTMLElement => {
      const details = this.containerEl.createEl("details", {
        cls: `crisp-ann-setting-card${open ? " is-open" : ""}`,
      });
      if (open) {
        details.open = true;
      }
      const summary = details.createEl("summary", {
        cls: "crisp-ann-setting-card__header",
      });

      const titleEl = summary.createDiv("crisp-ann-setting-card__title-group");
      titleEl.createDiv({ cls: "crisp-ann-setting-card__title", text: title });
      if (description) {
        titleEl.createDiv({ cls: "crisp-ann-setting-card__desc", text: description });
      }

      summary.createDiv({ cls: "crisp-ann-setting-card__chevron" });

      const contentWrapper = details.createDiv("crisp-ann-setting-card__content-wrapper");
      const body = contentWrapper.createDiv("crisp-ann-setting-card__body");

      summary.addEventListener("click", (evt) => {
        evt.preventDefault();
        if (details.classList.contains("is-closing")) {
          return;
        }
        if (details.open) {
          details.classList.remove("is-open");
          details.classList.add("is-closing");
          window.setTimeout(() => {
            details.open = false;
            details.classList.remove("is-closing");
          }, 240);
        } else {
          details.open = true;
          window.requestAnimationFrame(() => {
            details.classList.add("is-open");
          });
        }
      });

      return body;
    };

    const licenseGroup = createGroup(
      t("软件授权", "License"),
      t("Ed25519 本地验签；联网时登记设备，离线时仍可使用", "Ed25519 local signature check. Registers the device when online and still works offline."),
      true,
    );

    const statusSetting = new Setting(licenseGroup)
      .setName(t("当前激活状态", "License status"))
      .setDesc(t("正在验证授权状态...", "Verifying license status..."));

    if (this.plugin.settings.licenseCode) {
      void this.plugin.activateLicense().then((verifyRes) => {
        if (verifyRes.valid && verifyRes.payload) {
          statusSetting.setDesc(
            t(`✅ 已激活（授权给: ${verifyRes.payload.userName}，到期时间: ${verifyRes.payload.expiresAt.split("T")[0]}）`, `✅ Activated (licensed to ${verifyRes.payload.userName}, expires ${verifyRes.payload.expiresAt.split("T")[0]})`),
          );
        } else {
          statusSetting.setDesc(
            t(`❌ 未激活（${verifyRes.reason || "授权码无效"}）`, `❌ Not activated (${verifyRes.reason || "invalid license key"})`),
          );
        }
      });
    } else {
      statusSetting.setDesc(t("❌ 未激活（尚未输入 Crisp 授权码）", "❌ Not activated (no Crisp license key entered yet)"));
    }

    new Setting(licenseGroup)
      .setName(t("输入授权码", "Enter license key"))
      .setDesc(t("粘贴购买获取的 Crisp Suite 授权码完成激活。", "Paste the Crisp Suite license key you received to activate."))
      .addText((text) => text
        .setPlaceholder(t("粘贴 Crisp 授权码...", "Paste your Crisp license key..."))
        .setValue(this.plugin.settings.licenseCode)
        .onChange(async (value) => {
          this.plugin.settings.licenseCode = normalizeLicenseCode(value);
          await this.plugin.saveSettings();
        }))
      .addButton((button) => button
        .setButtonText(t("激活 / 重新验证", "Activate / re-verify"))
        .setCta()
        .onClick(async () => {
          const result = await this.plugin.activateLicense();
          if (result.valid && result.payload) {
            new Notice(t(`🎉 Crisp Annotations 激活成功！欢迎使用，${result.payload.userName}`, `🎉 Crisp Annotations activated. Welcome, ${result.payload.userName}!`));
            this.display();
          } else {
            new Notice(t(`❌ 激活失败: ${result.reason}`, `❌ Activation failed: ${result.reason}`));
          }
        }));

    const syncConditionalSettings = (): void => {
      customFontSetting?.settingEl.classList.toggle(
        "crisp-ann-setting--hidden",
        this.plugin.settings.annotationFontMode !== "custom",
      );
      marginWidthSetting?.settingEl.classList.toggle(
        "crisp-ann-setting--hidden",
        this.plugin.settings.annotationLayout === "inline",
      );
      curveSetting?.settingEl.classList.toggle(
        "crisp-ann-setting--hidden",
        this.plugin.settings.arrowStyle !== "custom-curve",
      );
    };

    this.containerEl.createEl("p", {
      cls: "crisp-ann-settings-intro",
      text: t("默认值会写入新标注；阅读布局、笔记字体与连接线设置会更新所有标注。", "Defaults are written into new annotations. Reading layout, note font and connector settings update all annotations."),
    });

    // 1. Defaults Group (Default Open)
    const defaultsBody = createGroup(
      t("新标注默认值", "New annotation defaults"),
      t("添加标注时，这些选项会写入 Markdown。", "These options are written into the Markdown when you add an annotation."),
      true,
    );

    new Setting(defaultsBody)
      .setName(t("默认位置", "Default placement"))
      .setDesc(t("内联位置，或页边布局激活时的首选侧。", "Inline placement, or the preferred side when a margin layout is active."))
      .addDropdown((dropdown) => {
        for (const place of ANNOTATION_PLACES) {
          dropdown.addOption(place, PLACE_LABELS[place]);
        }
        dropdown
          .setValue(this.plugin.settings.defaultPlace)
          .onChange(async (value) => {
            this.plugin.settings.defaultPlace = value as AnnotationPlace;
            await this.plugin.saveSettings();
          });
      });

    new Setting(defaultsBody)
      .setName(t("默认颜色", "Default color"))
      .setDesc(t("标注弹窗中初始选中的颜色。", "The color selected by default in the annotation dialog."))
      .addDropdown((dropdown) => {
        for (const color of ANNOTATION_COLORS) {
          dropdown.addOption(color, COLOR_LABELS[color]);
        }
        dropdown
          .setValue(this.plugin.settings.defaultColor)
          .onChange(async (value) => {
            this.plugin.settings.defaultColor = value as AnnotationColor;
            await this.plugin.saveSettings();
          });
      });

    new Setting(defaultsBody)
      .setName(t("默认高亮标注目标", "Highlight target by default"))
      .setDesc(t("仍可在每个标注的弹窗中单独修改。", "You can still change it per annotation in its dialog."))
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.defaultMark)
        .onChange(async (value) => {
          this.plugin.settings.defaultMark = value;
          await this.plugin.saveSettings();
        }));

    // 2. Reading Layout Group
    const layoutBody = createGroup(
      t("阅读布局", "Reading layout"),
      t("控制阅读模式下所有标注笔记的渲染位置。", "Controls where annotation notes are rendered in reading view."),
      false,
    );

    new Setting(layoutBody)
      .setName(t("自测遮罩模式 (Active Recall)", "Active recall mask mode"))
      .setDesc(t("开启后批注文字默认遮罩；点击或按 Enter 揭晓，双击或按 Shift+Enter 编辑。", "Annotation text is masked by default. Click or press Enter to reveal, double-click or press Shift+Enter to edit."))
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.recallMode)
        .onChange(async (value) => {
          await this.plugin.setRecallMode(value, false);
        }));

    new Setting(layoutBody)
      .setName(t("标注布局", "Annotation layout"))
      .setDesc(t("智能页边跟随每个标注的首选侧，并按需重新平衡。", "Smart margins follow each annotation's preferred side and rebalance as needed."))
      .addDropdown((dropdown) => {
        for (const layout of ANNOTATION_LAYOUTS) {
          dropdown.addOption(layout, ANNOTATION_LAYOUT_LABELS[layout]);
        }
        dropdown
          .setValue(this.plugin.settings.annotationLayout)
          .onChange(async (value) => {
            this.plugin.settings.annotationLayout = value as AnnotationLayout;
            syncConditionalSettings();
            await this.plugin.saveSettings();
          });
      });

    marginWidthSetting = new Setting(layoutBody)
      .setName(t("页边笔记宽度", "Margin note width"))
      .setDesc(t("可选 140–260px；窄面板自动回退为内联。", "140–260px. Narrow panes fall back to inline automatically."))
      .addSlider((slider) => slider
        .setLimits(140, 260, 10)
        .setValue(this.plugin.settings.marginNoteWidth)
        .setInstant(false)
        .setDynamicTooltip()
        .onChange(async (value) => {
          this.plugin.settings.marginNoteWidth = value;
          await this.plugin.saveSettings();
        }));

    // 3. Appearance & Typography Group
    const appearanceBody = createGroup(
      t("标注外观", "Annotation appearance"),
      t("全局字体、主题预设与可复用的自定义颜色。", "Global font, theme presets and a reusable custom color."),
      false,
    );

    new Setting(appearanceBody)
      .setName(t("颜色主题预设", "Color theme preset"))
      .setDesc(t("切换全局配色（Classic、莫兰迪、Kindle Paper、赛博霓虹）。", "Switch the global palette (Classic, Morandi, Kindle Paper, Cyber Neon)."))
      .addDropdown((dropdown) => {
        for (const theme of COLOR_THEMES) {
          dropdown.addOption(theme, COLOR_THEME_LABELS[theme]);
        }
        dropdown
          .setValue(this.plugin.settings.colorTheme)
          .onChange(async (value) => {
            this.plugin.settings.colorTheme = value as ColorTheme;
            this.plugin.applyAppearanceSettings();
            await this.plugin.saveSettings();
          });
      });

    new Setting(appearanceBody)
      .setName(t("自定义标注颜色", "Custom annotation color"))
      .setDesc(t("用于所有保存颜色为「自定义」的标注。", "Used by all annotations saved with the custom color."))
      .addColorPicker((picker) => {
        customColorPicker = picker;
        picker
          .setValue(this.plugin.settings.customColor)
          .onChange(async (value) => {
            const normalized = normalizeHexColor(value)
              ?? DEFAULT_SETTINGS.customColor;
            this.plugin.settings.customColor = normalized;
            customColorInput?.setValue(normalized);
            await this.plugin.saveSettings();
          });
      })
      .addText((text) => {
        customColorInput = text;
        text
          .setPlaceholder("#3b82f6")
          .setValue(this.plugin.settings.customColor);
        text.inputEl.maxLength = 7;
        text.inputEl.addClass("crisp-ann-setting-color-hex");
        text.inputEl.addEventListener("change", async () => {
          const normalized = normalizeHexColor(text.getValue());
          if (!normalized) {
            new Notice(t("请输入 3 或 6 位十六进制颜色，例如 #3b82f6。", "Enter a 3- or 6-digit hex color, for example #3b82f6."));
            text.setValue(this.plugin.settings.customColor);
            return;
          }
          this.plugin.settings.customColor = normalized;
          customColorPicker?.setValue(normalized);
          text.setValue(normalized);
          await this.plugin.saveSettings();
        });
      });

    new Setting(appearanceBody)
      .setName(t("标注字体", "Annotation font"))
      .setDesc(t("只影响标注笔记；目标文本保持正文字体。", "Only affects annotation notes. Target text keeps the body font."))
      .addDropdown((dropdown) => {
        for (const mode of ANNOTATION_FONT_MODES) {
          dropdown.addOption(mode, FONT_MODE_LABELS[mode]);
        }
        dropdown
          .setValue(this.plugin.settings.annotationFontMode)
          .onChange(async (value) => {
            this.plugin.settings.annotationFontMode = value as AnnotationFontMode;
            syncConditionalSettings();
            await this.plugin.saveSettings();
          });
      });

    customFontSetting = new Setting(appearanceBody)
      .setName(t("自定义字体族", "Custom font family"))
      .setDesc(t('CSS font-family，例如 "LXGW WenKai", cursive。', 'CSS font-family, for example "LXGW WenKai", cursive.'))
      .addText((text) => {
        text
          .setPlaceholder('"LXGW WenKai", cursive')
          .setValue(this.plugin.settings.customFontFamily)
          .onChange(async (value) => {
            this.plugin.settings.customFontFamily = value;
            await this.plugin.saveSettings();
          });
      });

    // 4. Connector Group
    const connectorBody = createGroup(
      t("连接线", "Connectors"),
      t("内联与页边标注共用的全局线条样式。", "Global line style shared by inline and margin annotations."),
      false,
    );

    new Setting(connectorBody)
      .setName(t("箭头样式", "Arrow style"))
      .setDesc(t("选择手绘、直线、自定义曲线、螺旋、波浪或双线。", "Choose hand-drawn, straight, custom curve, spiral, wavy or double underline."))
      .addDropdown((dropdown) => {
        for (const style of ARROW_STYLES) {
          dropdown.addOption(style, ARROW_STYLE_LABELS[style]);
        }
        dropdown
          .setValue(this.plugin.settings.arrowStyle)
          .onChange(async (value) => {
            this.plugin.settings.arrowStyle = value as ArrowStyle;
            syncConditionalSettings();
            await this.plugin.saveSettings();
          });
      });

    new Setting(connectorBody)
      .setName(t("箭头线条", "Arrow line"))
      .setDesc(t("使用实线或虚线连接；箭头保持清晰。", "Use a solid or dashed connector. The arrowhead stays crisp."))
      .addDropdown((dropdown) => {
        for (const style of ARROW_STROKE_STYLES) {
          dropdown.addOption(style, ARROW_STROKE_LABELS[style]);
        }
        dropdown
          .setValue(this.plugin.settings.arrowStrokeStyle)
          .onChange(async (value) => {
            this.plugin.settings.arrowStrokeStyle = value as ArrowStrokeStyle;
            await this.plugin.saveSettings();
          });
      });

    curveSetting = new Setting(connectorBody)
      .setName(t("自定义曲线", "Custom curve"))
      .setDesc(t("负值与正值使线条向相反方向弯曲。", "Negative and positive values bend the line in opposite directions."))
      .addSlider((slider) => slider
        .setLimits(-100, 100, 5)
        .setValue(this.plugin.settings.arrowCurve)
        .setInstant(false)
        .setDynamicTooltip()
        .onChange(async (value) => {
          this.plugin.settings.arrowCurve = value;
          await this.plugin.saveSettings();
        }));

    // 5. Editing Group
    const editingBody = createGroup(
      t("编辑", "Editing"),
      t("控制写作时标注元数据的呈现方式。", "Controls how annotation metadata appears while you write."),
      false,
    );

    new Setting(editingBody)
      .setName(t("紧凑编辑器预览", "Compact editor preview"))
      .setDesc(t("用光标外的紧凑徽章替代标注元数据。", "Replace annotation metadata with a compact badge when the cursor is outside it."))
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.editorPreview)
        .onChange(async (value) => {
          this.plugin.settings.editorPreview = value;
          await this.plugin.saveSettings();
        }));

    new Setting(editingBody)
      .setName(t("标注面板", "Annotation dialog"))
      .addDropdown((dropdown) => dropdown
        .addOption("radio", t("收音机", "Radio"))
        .addOption("simple", t("简约", "Simple"))
        .setValue(this.plugin.settings.dialogStyle)
        .onChange(async (value) => {
          this.plugin.settings.dialogStyle = value as DialogStyle;
          await this.plugin.saveSettings();
        }));

    new Setting(editingBody)
      .setName(t("记住上次选择", "Remember last choice"))
      .setDesc(t("新建标注时复用上次的位置、颜色与高亮选择。", "Reuse the last placement, color and highlight choice for new annotations."))
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings.rememberLastChoice)
        .onChange(async (value) => {
          this.plugin.settings.rememberLastChoice = value;
          await this.plugin.saveSettings();
        }));

    syncConditionalSettings();
    renderAboutCard(
      this.containerEl,
      "Crisp Annotations",
      t("把高亮、批注与思考线索自然留在 Obsidian 笔记中。", "Keep highlights, margin notes and your train of thought right inside your Obsidian notes."),
    );
  }
}
