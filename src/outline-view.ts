import {
  ItemView,
  setIcon,
  type TFile,
  type WorkspaceLeaf,
} from "obsidian";
import {
  ANNOTATION_COLORS,
  findAnnotations,
  type AnnotationMatch,
} from "./annotation-syntax";
import type { CrispAnnotationsSettings } from "./settings";
import { annotationsEntitled } from "./entitlement";
import { COLOR_LABELS, PLACE_LABELS } from "./constants";
import {
  filterVaultAnnotationEntries,
  type VaultAnnotationColorFilter,
  type VaultAnnotationEntry,
} from "./vault-annotation-index";
import type { DraftAction, NoteDraft } from "./drafts";
import { t } from "./i18n";

export interface OutlineDraftHost {
  list(path: string): NoteDraft[];
  act(action: DraftAction, path: string, id: string): void;
}

type OutlineScope = "current" | "vault" | "drafts";

export const OUTLINE_VIEW_TYPE = "crisp-annotations-outline-view";

export type OutlineAnnotationAction = "edit" | "toggle-mark" | "copy" | "pulse" | "remove";

export interface OutlineAnnotationContext {
  annotation: AnnotationMatch;
  filePath: string | null;
  sourceLeaf: WorkspaceLeaf | null;
}

export type OutlineAnnotationActionHandler = (
  action: OutlineAnnotationAction,
  context: OutlineAnnotationContext,
) => void;

export const COLOR_ICONS: Record<string, string> = {
  neutral: "⬤",
  amber: "🟤",
  orange: "🟠",
  blue: "🔵",
  green: "🟢",
  red: "🔴",
  purple: "🟣",
  rainbow: "🌈",
};

export const COLOR_HEX: Record<string, string> = {
  neutral: "#6b7280",
  amber: "#b8751a",
  orange: "#FC9445",
  blue: "#3b72c4",
  green: "#2f8f5b",
  red: "#c45a38",
  purple: "#8657c8",
  rainbow: "#ff1493",
  custom: "var(--crisp-ann-custom-color, #3b82f6)",
};

export class CrispAnnotationsOutlineView extends ItemView {
  private annotations: AnnotationMatch[] = [];
  private vaultAnnotations: VaultAnnotationEntry[] = [];
  private sourceLeaf: WorkspaceLeaf | null = null;
  private outlineScope: OutlineScope = "current";
  private searchQuery = "";
  private colorFilter: VaultAnnotationColorFilter = "all";
  private vaultLoading = false;
  private activeAnnotation: { filePath: string; from: number } | null = null;
  private renderedScope: OutlineScope | null = null;
  private draftHost: OutlineDraftHost | null = null;
  private pendingDraftRemoval: string | null = null;
  private readonly settingsProvider: () => CrispAnnotationsSettings;
  private entitlementOwner: object | null = null;
  private openActivation: (() => void) | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    settingsProvider: () => CrispAnnotationsSettings,
    private readonly onVaultScopeRequested?: () => void,
    private readonly onAnnotationAction?: OutlineAnnotationActionHandler,
    private readonly canSendToPulse?: () => boolean,
  ) {
    super(leaf);
    this.settingsProvider = settingsProvider;
  }

  /** Content shows only while this owner holds a verified license (see entitlement.ts). */
  bindEntitlement(owner: object, openActivation?: () => void): this {
    this.entitlementOwner = owner;
    this.openActivation = openActivation ?? null;
    return this;
  }

  /** The drafts tab appears only while a host is bound. */
  bindDrafts(host: OutlineDraftHost): this {
    this.draftHost = host;
    return this;
  }

  rerender(): void {
    this.render();
  }

  getViewType(): string {
    return OUTLINE_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t("标注中心", "Annotation center");
  }

  getIcon(): string {
    return "message-square-text";
  }

  async onOpen(): Promise<void> {
    this.containerEl.addClass("crisp-ann-outline-view");
    this.render();
  }

  async onClose(): Promise<void> {
    this.containerEl.empty();
  }

  refresh(source: string, sourceLeaf?: WorkspaceLeaf | null): void {
    this.annotations = findAnnotations(source);
    if (sourceLeaf) {
      this.sourceLeaf = sourceLeaf;
    }
    this.render();
  }

  refreshVault(entries: VaultAnnotationEntry[]): void {
    this.vaultAnnotations = entries;
    if (this.outlineScope === "vault") {
      this.render();
    }
  }

  setVaultLoading(loading: boolean): void {
    this.vaultLoading = loading;
    if (this.outlineScope === "vault") {
      this.render();
    }
  }

  setActiveAnnotation(filePath: string, from: number): void {
    if (
      this.activeAnnotation?.filePath === filePath
      && this.activeAnnotation.from === from
    ) {
      return;
    }
    this.activeAnnotation = { filePath, from };
    this.applyActiveAnnotation();
  }

  clearActiveAnnotation(): void {
    if (!this.activeAnnotation) {
      return;
    }
    this.activeAnnotation = null;
    this.applyActiveAnnotation();
  }

  private applyActiveAnnotation(): void {
    let activeItem: HTMLElement | null = null;
    for (const item of this.containerEl.querySelectorAll<HTMLElement>(
      ".crisp-ann-outline-item",
    )) {
      const active = Boolean(
        this.activeAnnotation
        && item.dataset.crispAnnFile === this.activeAnnotation.filePath
        && Number(item.dataset.crispAnnFrom) === this.activeAnnotation.from,
      );
      item.classList.toggle("is-active", active);
      if (active) {
        activeItem = item;
        item.setAttribute("aria-current", "true");
      } else {
        item.removeAttribute("aria-current");
      }
    }
    if (typeof activeItem?.scrollIntoView === "function") {
      activeItem.scrollIntoView({ block: "nearest" });
    }
  }

  private render(): void {
    const container = this.containerEl;
    if (!annotationsEntitled(this.entitlementOwner)) {
      this.renderedScope = null;
      this.renderLocked(container);
      return;
    }
    // Refreshes arrive on every edit; keep the reader's place unless the scope changed.
    const scrollTop = this.renderedScope === this.outlineScope ? container.scrollTop : 0;
    this.renderedScope = this.outlineScope;
    this.renderContent(container);
    container.scrollTop = scrollTop;
  }

  private renderLocked(container: HTMLElement): void {
    container.empty();
    const card = container.createDiv({ cls: "crisp-ann-outline-locked" });
    card.createEl("h4", { text: t("Crisp Annotations 未激活", "Crisp Annotations is not activated") });
    card.createEl("p", { text: t("激活后显示标注和标注中心。标注写在笔记原文里，未激活时按普通文本显示。", "Activate to show annotations and the annotation center. Annotations live in your note text and show as plain text until activated.") });
    const button = card.createEl("button", { text: t("输入授权码", "Enter license key"), cls: "mod-cta" });
    button.addEventListener("click", () => this.openActivation?.());
  }

  private renderContent(container: HTMLElement): void {
    container.empty();

    const scope = container.createDiv({
      cls: "crisp-ann-outline-scope",
    });
    const options: { value: OutlineScope; label: string }[] = [
      { value: "current", label: t("当前文档", "Current note") },
      { value: "vault", label: t("整个仓库", "Whole vault") },
    ];
    if (this.draftHost) options.push({ value: "drafts", label: t("草稿", "Drafts") });
    if (!this.draftHost && this.outlineScope === "drafts") this.outlineScope = "current";
    for (const option of options) {
      const button = scope.ownerDocument.createElement("button");
      button.type = "button";
      button.className = "crisp-ann-outline-scope__button";
      button.textContent = option.label;
      button.setAttribute("aria-pressed", String(this.outlineScope === option.value));
      button.addEventListener("click", () => {
        this.outlineScope = option.value;
        this.render();
        if (option.value === "vault") {
          this.onVaultScopeRequested?.();
        }
      });
      scope.appendChild(button);
    }

    if (this.outlineScope === "vault") {
      this.renderVaultContent(container);
      return;
    }

    if (this.outlineScope === "drafts") {
      this.renderDrafts(container);
      return;
    }

    if (this.annotations.length === 0) {
      const empty = container.createDiv({
        cls: "crisp-ann-outline-empty",
      });
      empty.createSpan({
        text: t("当前文档没有标注", "No annotations in this note"),
      });
      return;
    }

    const header = container.createDiv({
      cls: "crisp-ann-outline-header",
    });
    header.createSpan({
      text: t(`标注 (${this.annotations.length})`, `Annotations (${this.annotations.length})`),
    });

    const list = container.createDiv({
      cls: "crisp-ann-outline-list",
    });

    for (const annotation of this.annotations) {
      this.renderAnnotationItem(list, annotation);
    }
  }

  private renderDrafts(container: HTMLElement): void {
    const path = (this.sourceLeaf?.view as { file?: { path?: string } } | undefined)?.file?.path;
    const drafts = path && this.draftHost ? [...this.draftHost.list(path)].reverse() : [];
    if (!path || drafts.length === 0) {
      container.createDiv({ cls: "crisp-ann-outline-empty" }).createSpan({
        text: path ? t(t("选中正文，右键「移入草稿」", "Select text, then right-click and choose Move to drafts"), "Select text, then right-click and choose Move to drafts") : t(t("打开一篇笔记后显示它的草稿", "Open a note to see its drafts"), "Open a note to see its drafts"),
      });
      return;
    }
    container.createDiv({ cls: "crisp-ann-outline-header" }).createSpan({ text: t(`草稿 (${drafts.length})`, `Drafts (${drafts.length})`) });
    const list = container.createDiv({ cls: "crisp-ann-outline-list" });
    for (const draft of drafts) {
      const item = list.createDiv({ cls: "crisp-ann-draft" });
      item.createDiv({ cls: "crisp-ann-draft__text", text: draft.text });
      const meta = item.createDiv({ cls: "crisp-ann-draft__meta" });
      meta.createSpan({ cls: "crisp-ann-draft__time", text: formatDraftTime(draft.createdAt) });
      const actions = meta.createDiv({ cls: "crisp-ann-draft__actions" });
      const removing = this.pendingDraftRemoval === draft.id;
      for (const action of [
        { value: "insert", label: t("插回光标处", "Insert at cursor"), icon: "corner-down-left" },
        { value: "copy", label: t("复制", "Copy"), icon: "copy" },
        { value: "remove", label: removing ? t("再点一次删除", "Click again to delete") : t("删除", "Delete"), icon: removing ? "check" : "trash-2" },
      ] as const) {
        const button = actions.ownerDocument.createElement("button");
        button.type = "button";
        button.className = `crisp-ann-draft__action crisp-ann-draft__action--${action.value}${action.value === "remove" && removing ? " is-confirming" : ""}`;
        button.setAttribute("aria-label", action.label);
        button.title = action.label;
        setIcon(button, action.icon);
        button.addEventListener("click", () => {
          // Deleting is permanent, so it takes a second click on the same draft.
          if (action.value === "remove" && !removing) {
            this.pendingDraftRemoval = draft.id;
            this.render();
            return;
          }
          this.pendingDraftRemoval = null;
          this.draftHost?.act(action.value, path, draft.id);
        });
        actions.appendChild(button);
      }
    }
  }

  private renderVaultContent(container: HTMLElement): void {
    const toolbar = container.createDiv({
      cls: "crisp-ann-outline-search",
    });
    const search = toolbar.ownerDocument.createElement("input");
    search.type = "search";
    search.className = "crisp-ann-outline-search__input";
    search.placeholder = t("搜索原文、标注或文件…", "Search text, annotations or files…");
    search.setAttribute("aria-label", t("搜索全库标注", "Search annotations in the vault"));
    search.value = this.searchQuery;
    // Only the result list is rebuilt, so the input keeps focus and IME composition.
    search.addEventListener("input", (event) => {
      this.searchQuery = search.value;
      if (!(event as InputEvent).isComposing) {
        this.renderVaultResults(results);
      }
    });
    search.addEventListener("compositionend", () => {
      this.searchQuery = search.value;
      this.renderVaultResults(results);
    });
    toolbar.appendChild(search);

    const color = toolbar.ownerDocument.createElement("select");
    color.className = "crisp-ann-outline-search__color dropdown";
    color.setAttribute("aria-label", t("按颜色筛选标注", "Filter annotations by color"));
    for (const value of ["all", ...ANNOTATION_COLORS] as const) {
      const option = color.ownerDocument.createElement("option");
      option.value = value;
      option.textContent = value === "all" ? t(t("全部颜色", "All colors"), "All colors") : COLOR_LABELS[value];
      option.selected = value === this.colorFilter;
      color.appendChild(option);
    }
    color.addEventListener("change", () => {
      this.colorFilter = color.value as VaultAnnotationColorFilter;
      this.renderVaultResults(results);
    });
    toolbar.appendChild(color);

    const results = container.createDiv({
      cls: "crisp-ann-outline-results",
    });
    this.renderVaultResults(results);
  }

  private renderVaultResults(container: HTMLElement): void {
    container.empty();
    const entries = filterVaultAnnotationEntries(
      this.vaultAnnotations,
      this.searchQuery,
      this.colorFilter,
    );
    if (entries.length === 0) {
      const empty = container.createDiv({
        cls: "crisp-ann-outline-empty",
      });
      empty.createSpan({
        text: this.vaultLoading
          ? t("正在索引仓库标注…", "Indexing vault annotations…")
          : this.searchQuery.trim() || this.colorFilter !== "all"
            ? t("没有匹配的标注", "No matching annotations")
            : t("仓库中还没有标注", "No annotations in the vault yet"),
      });
      return;
    }

    const header = container.createDiv({
      cls: "crisp-ann-outline-header",
    });
    header.createSpan({
      text: entries.length === this.vaultAnnotations.length
        ? t(`全库标注 (${entries.length})`, `Vault annotations (${entries.length})`)
        : t(`筛选结果 (${entries.length}/${this.vaultAnnotations.length})`, `Results (${entries.length}/${this.vaultAnnotations.length})`),
    });

    const groups = new Map<string, VaultAnnotationEntry[]>();
    for (const entry of entries) {
      const group = groups.get(entry.file.path) ?? [];
      group.push(entry);
      groups.set(entry.file.path, group);
    }
    const list = container.createDiv({
      cls: "crisp-ann-outline-list crisp-ann-outline-list--vault",
    });
    for (const [path, groupEntries] of groups) {
      const group = list.createDiv({
        cls: "crisp-ann-outline-file-group",
      });
      const groupHeader = group.createDiv({
        cls: "crisp-ann-outline-file-group__header",
      });
      groupHeader.createSpan({
        cls: "crisp-ann-outline-file-group__name",
        text: groupEntries[0].file.basename,
      });
      groupHeader.createSpan({
        cls: "crisp-ann-outline-file-group__count",
        text: String(groupEntries.length),
      });
      group.createDiv({
        cls: "crisp-ann-outline-file-group__path",
        text: path,
      });
      for (const entry of groupEntries) {
        this.renderAnnotationItem(group, entry.annotation, entry);
      }
    }
  }

  private renderAnnotationItem(
    list: HTMLElement,
    annotation: AnnotationMatch,
    vaultEntry?: VaultAnnotationEntry,
  ): void {
    const item = list.createDiv({
      cls: `crisp-ann-outline-item crisp-ann-outline-item--${annotation.spec.color}`,
    });

    const colorDot = item.createSpan({
      cls: "crisp-ann-outline-item__color",
      attr: {
        "aria-label": annotation.spec.color,
        style: `color: ${COLOR_HEX[annotation.spec.color] ?? COLOR_HEX.neutral};`,
      },
    });
    colorDot.textContent = COLOR_ICONS[annotation.spec.color] ?? COLOR_ICONS.neutral;

    const body = item.createDiv({
      cls: "crisp-ann-outline-item__body",
    });

    body.createSpan({
      cls: "crisp-ann-outline-item__target",
      text: annotation.target.replace(/\n/g, " "),
    });

    body.createSpan({
      cls: "crisp-ann-outline-item__note",
      text: annotation.spec.note,
    });

    const meta = item.createDiv({
      cls: "crisp-ann-outline-item__meta",
    });
    meta.createSpan({
      cls: "crisp-ann-outline-item__place",
      text: PLACE_LABELS[annotation.spec.place] ?? annotation.spec.place,
    });
    if (!annotation.spec.mark) {
      meta.createSpan({
        cls: "crisp-ann-outline-item__no-mark",
        text: t("无高亮", "No highlight"),
      });
    }

    if (this.onAnnotationAction) {
      const actions = item.createDiv({
        cls: "crisp-ann-outline-item__actions",
      });
      const filePath = vaultEntry?.file.path
        ?? (this.sourceLeaf?.view as { file?: { path?: string } } | undefined)?.file?.path
        ?? null;
      const context: OutlineAnnotationContext = {
        annotation,
        filePath,
        sourceLeaf: vaultEntry ? null : this.sourceLeaf,
      };
      const actionList: { value: OutlineAnnotationAction; label: string; icon: string }[] = [
        { value: "edit", label: t("编辑标注", "Edit annotation"), icon: "pencil" },
        {
          value: "toggle-mark",
          label: annotation.spec.mark ? t("关闭原文高亮", "Turn off highlight") : t("开启原文高亮", "Turn on highlight"),
          icon: "highlighter",
        },
        { value: "copy", label: t("复制标注内容", "Copy annotation"), icon: "copy" },
      ];
      // Crisp Pulse 可用时才出现；没装 Pulse 时标注中心和原来一样
      if (filePath && this.canSendToPulse?.()) {
        actionList.push({ value: "pulse", label: t("记为想法（Crisp Pulse）", "Save as memo (Crisp Pulse)"), icon: "feather" });
      }
      actionList.push({ value: "remove", label: t("删除标注", "Remove annotation"), icon: "trash-2" });
      for (const action of actionList) {
        const button = actions.ownerDocument.createElement("button");
        button.type = "button";
        button.className = `crisp-ann-outline-item__action crisp-ann-outline-item__action--${action.value}`;
        button.setAttribute("aria-label", action.label);
        button.title = action.label;
        setIcon(button, action.icon);
        button.addEventListener("pointerdown", (event) => event.stopPropagation());
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          this.onAnnotationAction?.(action.value, context);
        });
        actions.appendChild(button);
      }
    }

    item.setAttribute("data-crisp-ann-from", String(annotation.from));
    item.setAttribute("data-crisp-ann-to", String(annotation.to));
    const itemFilePath = vaultEntry?.file.path
      ?? (this.sourceLeaf?.view as { file?: { path?: string } } | undefined)?.file?.path;
    if (itemFilePath) {
      item.setAttribute("data-crisp-ann-file", itemFilePath);
    }
    const active = Boolean(
      itemFilePath
      && this.activeAnnotation?.filePath === itemFilePath
      && this.activeAnnotation.from === annotation.from,
    );
    item.classList.toggle("is-active", active);
    if (active) {
      item.setAttribute("aria-current", "true");
    }
    item.addEventListener("click", () => {
      void this.navigateToAnnotation(annotation, vaultEntry);
    });
  }

  private async navigateToAnnotation(
    annotation: AnnotationMatch,
    vaultEntry?: VaultAnnotationEntry,
  ): Promise<void> {
    const activeMarkdownLeaf = this.app.workspace.getLeavesOfType("markdown").find(
      (leaf) => leaf === this.app.workspace.activeLeaf
    );
    let targetLeaf: WorkspaceLeaf | null | undefined;
    if (vaultEntry) {
      targetLeaf = this.app.workspace.getLeavesOfType("markdown").find((leaf) => (
        (leaf.view as { file?: { path?: string } }).file?.path === vaultEntry.file.path
      ));
      if (!targetLeaf) {
        const file = this.app.vault.getAbstractFileByPath(vaultEntry.file.path);
        if (!file) {
          return;
        }
        targetLeaf = this.app.workspace.getLeaf("tab");
        await targetLeaf.openFile(file as TFile, { active: true });
      }
    } else {
      targetLeaf = this.sourceLeaf
        ?? activeMarkdownLeaf
        ?? this.app.workspace.getLeavesOfType("markdown")[0];
    }
    const markdownView = targetLeaf?.view;
    if (!markdownView || !targetLeaf) {
      return;
    }

    const view = markdownView as {
      getMode?(): string;
      currentMode?: {
        applyScroll?(
          line: number,
          options?: { center?: boolean; highlight?: boolean },
        ): boolean;
      };
      editor?: {
        setCursor(pos: { line: number; ch: number }): void;
        offsetToPos(offset: number): { line: number; ch: number };
        scrollIntoView(
          range: { from: { line: number; ch: number }; to: { line: number; ch: number } },
          center?: boolean,
        ): void;
      };
    };
    const editor = view.editor;
    if (!editor) {
      return;
    }

    const from = editor.offsetToPos(annotation.targetFrom);
    const to = editor.offsetToPos(annotation.targetTo);
    editor.setCursor(from);
    this.app.workspace.setActiveLeaf(targetLeaf, { focus: true });
    void this.app.workspace.revealLeaf(targetLeaf);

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
}

function formatDraftTime(time: number): string {
  const date = new Date(time);
  const pad = (n: number) => String(n).padStart(2, "0");
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return t(`${date.getMonth() + 1}月${date.getDate()}日 ${clock}`, `${date.getMonth() + 1}/${date.getDate()} ${clock}`);
}
