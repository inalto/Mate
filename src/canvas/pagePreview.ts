// A picture of a page that is not open: what it will show when a page turn opens it, drawn off
// screen at the size of the view. The page being turned away slides beside it; the real page takes
// over once it has loaded. Text boxes, graphs, images and PDF pages are prepared first, best effort.
import { paintBackground, type SurfaceColors } from "./background";
import { sheetCountFor, sheetSize, type Camera, type SheetStack, type Viewport } from "./camera";
import { readyGraphs } from "../export/readyGraphs";
import { prepareImages } from "../images/load";
import type { ThemeName } from "../ink/types";
import { loadElements } from "../ipc/elements";
import { elementsQueue } from "../ipc/elementsQueue";
import type { Element, Page } from "../model/types";
import { prepareTextSnapshots, THUMBNAIL_TEXT_TIMEOUT_MS } from "../overlay/snapshot";
import { preparePdfPages } from "../pdf/render";
import "../renderers/builtins";
import { drawElement, type RenderOptions } from "../renderers/registry";
import { bottomOf, openingCamera } from "../stores/editor";
import { useSettingsStore } from "../stores/settings";
import { elementBounds, rectsOverlap } from "../tools/spatialIndex";
import { renderOrder } from "../tools/zorder";

/** Paper and desk colours of the live canvas (the theme's tokens). */
function surfaceColors(): SurfaceColors {
  const cs = getComputedStyle(document.documentElement);
  return {
    paper: cs.getPropertyValue("--canvas-page").trim() || "#ffffff",
    desk: cs.getPropertyValue("--canvas-desk").trim() || "#eef0f2",
  };
}

const stackOf = (page: Page, contentBottom: number): SheetStack => {
  const size = sheetSize(page, useSettingsStore.getState().settings.defaultPageAspectRatio);
  return { ...size, count: sheetCountFor(contentBottom, size.height) };
};

/** Paint `els` of `page` as seen through `camera` on a new canvas of the view's size. */
function paint(
  page: Page,
  els: readonly Element[],
  viewport: Viewport,
  camera: Camera,
  stack: SheetStack,
  theme: ThemeName,
  bitmaps: Pick<RenderOptions, "pdfTiles" | "textBitmaps"> = {},
): HTMLCanvasElement {
  const dpr = window.devicePixelRatio || 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(viewport.width * dpr));
  canvas.height = Math.max(1, Math.round(viewport.height * dpr));
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const colors = surfaceColors();
  ctx.fillStyle = page.mode === "page" ? colors.desk : colors.paper;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(dpr * camera.z, 0, 0, dpr * camera.z, dpr * camera.x, dpr * camera.y);
  const clip = { x: -camera.x / camera.z, y: -camera.y / camera.z, width: viewport.width / camera.z, height: viewport.height / camera.z };
  paintBackground(ctx, page.backgroundConfig, clip, { mode: page.mode, width: stack.width, height: stack.height, count: stack.count }, theme, colors);
  const opts: RenderOptions = { theme, zoomBucket: camera.z, pixelRatio: dpr, paper: colors.paper, ...bitmaps };
  for (const el of renderOrder(els)) if (rectsOverlap(elementBounds(el), clip)) drawElement(ctx, el, opts);
  return canvas;
}

/**
 * The view `page` opens with after a page turn at zoom `z`: its top, or with anchor "bottom" the end
 * of its sheets. Resolves once its elements are loaded and painted.
 */
export async function renderPagePreview(page: Page, viewport: Viewport, z: number, anchor: "top" | "bottom", theme: ThemeName): Promise<HTMLCanvasElement> {
  // Edits still in the write-behind queue (the other pane may show this page) land first.
  await elementsQueue.flushAll();
  const els = (await loadElements(page.id)).filter((e) => !e.deletedAt);
  const stack = stackOf(page, bottomOf(els));
  const camera = openingCamera(page, viewport, stack, z, anchor);
  const clip = { x: -camera.x / camera.z, y: -camera.y / camera.z, width: viewport.width / camera.z, height: viewport.height / camera.z };
  const seen = els.filter((e) => rectsOverlap(elementBounds(e), clip));
  const scale = camera.z * (window.devicePixelRatio || 1);
  await readyGraphs(seen);
  const textBitmaps = await prepareTextSnapshots(seen, theme, scale, { timeoutMs: THUMBNAIL_TEXT_TIMEOUT_MS });
  await prepareImages(seen);
  const pdfTiles = await preparePdfPages(seen, scale, { keep: true });
  return paint(page, seen, viewport, camera, stack, theme, { pdfTiles, textBitmaps });
}

/** The same view for a page that does not exist yet: one empty sheet with the paper of `like`. */
export function blankPreview(like: Page, viewport: Viewport, z: number, theme: ThemeName): HTMLCanvasElement {
  const stack = stackOf(like, 0);
  return paint(like, [], viewport, openingCamera(like, viewport, stack, z), stack, theme);
}
