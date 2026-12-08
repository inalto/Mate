// Origin labels: for each group of elements sent here from another page, a small button just
// above the group's top-left corner, in pane screen space. It names the origin page and a tap
// opens it (with the original framed when it still exists). The label is not an element: it is
// derived from the copies' `content.origin`, follows them and is never exported. Hidden while
// presenting, while a box is edited and while anything is dragged.
import { ArrowBendUpLeft } from "@phosphor-icons/react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { worldToScreen } from "../canvas/camera";
import { showToast } from "../components/Toast";
import { originGroups } from "../stores/originGroups";
import type { EditorStore } from "../stores/editor";
import { useNotebookStore } from "../stores/notebook";
import { goToOrigin } from "../stores/sendSelection";

/** Gap between the label and the group, and the least distance kept from the pane edge (screen px). */
const GAP = 4;
const EDGE = 4;
/** Height the label is assumed to take when clamping it to the top edge. */
const LABEL_H = 22;

export default function OriginLabels({ store }: { store: EditorStore }) {
  const { t } = useTranslation();
  const elements = store((s) => s.elements);
  const camera = store((s) => s.camera);
  const viewport = store((s) => s.viewport);
  const currentPageId = store((s) => s.pageId);
  const hidden = store((s) => s.presenting !== null || s.editingId !== null || s.dragging);
  const tree = useNotebookStore((s) => s.tree);
  // Pages can hold thousands of elements: the groups depend on the elements and pages, not on the camera.
  const groups = useMemo(() => {
    const live = new Set(tree.pages.filter((p) => !p.deletedAt).map((p) => p.id));
    return originGroups(elements.values(), (id) => live.has(id));
  }, [elements, tree.pages]);
  if (hidden || groups.length === 0) return null;

  const pages = new Map(tree.pages.map((p) => [p.id, p]));
  const sectionOf = (pageId: string | null) => (pageId ? pages.get(pageId)?.sectionId : undefined);
  const here = sectionOf(currentPageId);

  return (
    <>
      {groups.map((g) => {
        const a = worldToScreen(camera, { x: g.bounds.x, y: g.bounds.y });
        const b = worldToScreen(camera, { x: g.bounds.x + g.bounds.width, y: g.bounds.y + g.bounds.height });
        if (b.x < 0 || b.y < 0 || a.x > viewport.width || a.y > viewport.height) return null;
        const page = pages.get(g.pageId)!;
        const section = tree.sections.find((s) => s.id === page.sectionId);
        const name = section && page.sectionId !== here ? `${section.title} › ${page.title}` : page.title;
        const label = t("selection.goToOriginNamed", { page: name });
        // At the top or left edge the label slides down or right so it stays inside the pane.
        const left = Math.max(EDGE, Math.min(a.x, viewport.width - EDGE - 40));
        const top = Math.max(EDGE, a.y - LABEL_H - GAP);
        return (
          <button
            key={g.key}
            type="button"
            className="origin-label"
            aria-label={label}
            title={label}
            style={{ left, top, maxWidth: Math.max(60, viewport.width - left - EDGE) }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              void goToOrigin({ content: { origin: { pageId: g.pageId, elementId: g.elementId } } }).then(
                (r) => r === "gone" && showToast(t("selection.originGone")),
              );
            }}
          >
            <ArrowBendUpLeft size={12} aria-hidden="true" />
            <span className="origin-label-text">{name}</span>
          </button>
        );
      })}
    </>
  );
}
