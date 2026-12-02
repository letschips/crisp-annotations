import { findAnnotationAt } from "./annotation-syntax";
import { CRISP_ANNOTATION_ICON_NAME } from "./icons";
import { t } from "./i18n";

interface AnnotationMenuItem {
  setTitle(title: string): AnnotationMenuItem;
  setIcon(icon: string): AnnotationMenuItem;
  setSection(section: string): AnnotationMenuItem;
  onClick(callback: () => void): AnnotationMenuItem;
}

interface AnnotationMenu {
  addItem(configure: (item: AnnotationMenuItem) => void): unknown;
}

interface AnnotationEditor {
  getSelection(): string;
  getValue(): string;
  getCursor(): unknown;
  posToOffset(position: unknown): number;
}

export function addAnnotationContextMenuItem<TEditor extends AnnotationEditor>(
  menu: AnnotationMenu,
  editor: TEditor,
  open: (editor: TEditor) => void,
  remove?: (editor: TEditor) => void,
  toggleHighlight?: (editor: TEditor) => void,
): boolean {
  const cursorOffset = editor.posToOffset(editor.getCursor());
  const existing = findAnnotationAt(editor.getValue(), cursorOffset);
  const canOpen = Boolean(editor.getSelection()) || Boolean(existing);
  if (!canOpen) {
    return false;
  }

  const mainTitle = existing ? t("编辑标注", "Edit annotation") : t("添加标注", "Add annotation");
  menu.addItem((item) => item
    .setTitle(mainTitle)
    .setIcon(CRISP_ANNOTATION_ICON_NAME)
    .setSection("action")
    .onClick(() => open(editor)));

  if (existing && toggleHighlight) {
    const highlightTitle = existing.spec.mark ? t("关闭原文高亮", "Turn off highlight") : t("开启原文高亮", "Turn on highlight");
    menu.addItem((item) => item
      .setTitle(highlightTitle)
      .setIcon("highlighter")
      .setSection("action")
      .onClick(() => toggleHighlight(editor)));
  }

  if (existing && remove) {
    menu.addItem((item) => item
      .setTitle(t("删除标注", "Remove annotation"))
      .setIcon("eraser")
      .setSection("action")
      .onClick(() => remove(editor)));
  }
  return true;
}
