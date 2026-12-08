// Canvas editor surface: a static layer (background + committed elements via SnapshotCache) under an
// interaction layer (live stroke, tool overlays). Camera math lives in camera.ts/gestures.ts, the
// stroke pipeline in strokeCommit.ts, eraser/lasso/selection in toolInteractions.ts; this file wires
// DOM events, the editor store and rendering together.
import { useEffect, useRef } from "react";
import { renderStroke } from "../ink/render";
import { isScribbleGesture, scribbleHits } from "../ink/scribble";
import type { ThemeName } from "../ink/types";
import { elementsQueue } from "../ipc/elementsQueue";
import type { Element, Point, Settings } from "../model/types";
import { withShapeLabel } from "../shapes/label";
import { hasEditor } from "../overlay/editorRegistry";
import { boxSnapshots } from "../renderers/boxSnapshot";
import "../renderers/builtins";
import { drawElement } from "../renderers/registry";
import { clampToPage, isInkTool, sheetStack, useEditorStore, type EditorStore } from "../stores/editor";
import { renderOrder } from "../tools/zorder";
import { coverBoxActive, isCover } from "../covers/cover";
import { coverTargetOf, dimOf } from "../covers/tap";
import { runOf } from "../covers/panes";
import { current, isActive } from "../covers/run";
import { useSettingsStore } from "../stores/settings";
import ZoomIndicator from "./ZoomIndicator";
import LineCapsPopover from "../components/LineCapsPopover";
import { ConnectorLabelPopover } from "../components/LabelPopover";
import { openLineCaps } from "../stores/lineCaps";
import MediaLayer from "../media/MediaLayer";
import { paintBackground, PRESENT_BACKDROP, presentBackdrop, type SurfaceColors } from "./background";
import { boxRect, elementBounds, type Rect } from "../tools/spatialIndex";
import { FRAME_RADIUS } from "../frames/contain";
import { clearMindmapCache } from "../mindmap/cache";
import { animateCamera, screenToWorld, worldToScreen, type Camera, type Vec2 } from "./camera";
import { applyWheel, DOUBLE_TAP_ZOOM_FACTOR, doubleTapFit, dragPan, fingerTapOf, gestureTapOf, isFingerDoubleTap, pinchCamera, SNAP_BACK_MS, TWO_FINGER_DOUBLE_TAP_PX, zoomBy, type FingerTap, type PinchStart } from "./gestures";
import { createPointerAdapter, type PalmRejection } from "./input";
import { cameraFlingApply, releaseVelocity, startFling } from "./momentum";
import { canTurnAt, detectSwipe, type SwipeSample } from "./pageSwipe";
import { axisOf, followOffset, pageDelta, turnEnds, TURN_RESISTANCE } from "./pageTurn";
import { blankPreview, renderPagePreview } from "./pagePreview";
import { completeTurn, returnTurn } from "./pageTurnRun";
import { beginTurn, clearTurn, dragTurn, reducedMotion, setTurnImage, turnOf } from "./pageTurnStore";
import { neighbourPage, turnAnchor, turnPage } from "../keys/editorCommands";
import { SnapshotCache, type SnapshotContext } from "./snapshot";
import { createInkSnap, drawSnapFlash, dwellSlopFor, inkSnapAllowed, snapShapeElement, SNAP_FLASH_MS, type InkSnap } from "./inkSnap";
import { clampToRect, inRect, sheetRectAt } from "./pageBounds";
import { drawLengthReadout, finalGuidedLength, finishGuided, guideFor, projectOnLine, readoutColors, type GuidedSnap } from "../ruler/guide";
import type { Line } from "../ruler/pose";
import { formatLength, lengthSnapUnits } from "../ruler/scale";
import { createStrokeBuilder, strokeElement, type StrokeBuilder } from "./strokeCommit";
import type { RecognizedShape } from "../shapes/recognize";
import { selectionBounds } from "../tools/lasso";
import { createDismissPress, createToolController, HIT_SLOP_PX, hitTest, HOLD_SLOP_PX, pointerTool, rectContains, TAP_MS } from "./toolInteractions";
import { createTutorInk } from "./tutorInk";
import { consumeDismissDown, paneOfStore } from "../stores/tutor";
import { useAiStatus } from "../tutor/aiStatus";
import { drawTutorMarkers, drawTutorTip, hitTutorMarker } from "../tutor/overlay";
import { useTutorViews } from "../tutor/useTutor";
import { attachDropPaste } from "./dropPaste";
import { createPenInkHaptics } from "./haptics";
import { platformOs } from "../platform";
import { drawDimmed, replayTapOf } from "../recording/replay";
import { markerTargetOf } from "../recording/panes";

/** Ink-to-shape flash colour (the tools' overlay accent). */
const SNAP_FLASH_COLOR = "#4a5d4e";

/** Width of the outline around the cover a study run is asking (screen px). */
const ASKED_OUTLINE_PX = 2;

/** The accent colour of the interface (the study run's outline). */
const accentColor = (): string => getComputedStyle(document.documentElement).getPropertyValue("--color-primary").trim() || SNAP_FLASH_COLOR;

/** Distance of the ruler's length readout from the end of the stroke, away from the ruler (screen px). */
const READOUT_OFFSET_PX = 24;

/** Quiet period after the last camera change before the snapshot is re-rasterised. */
const RASTER_DEBOUNCE_MS = 150;

const nextFrame = (cb: () => void): void => {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(cb);
  else setTimeout(cb, 16);
};

function surfaceColors(): SurfaceColors {
  const cs = getComputedStyle(document.documentElement);
  return {
    paper: cs.getPropertyValue("--canvas-page").trim() || "#ffffff",
    desk: cs.getPropertyValue("--canvas-desk").trim() || "#eef0f2",
  };
}

const asCtx = (ctx: SnapshotContext) => ctx as unknown as CanvasRenderingContext2D;

/**
 * Mind-map layouts measured before the web fonts finished loading keep fallback-font widths: the
 * layout memo is cleared once when `document.fonts.ready` resolves (each mounted view then repaints).
 */
const mindmapFontsReady: Promise<void> | null =
  typeof document !== "undefined" && document.fonts?.ready ? document.fonts.ready.then(() => clearMindmapCache()) : null;

/** Imperative renderer + input wiring for one mounted page. Returns a handle for React effects. */
function createEngine(
  store: EditorStore,
  pageId: string,
  host: HTMLDivElement,
  staticCanvas: HTMLCanvasElement,
  liveCanvas: HTMLCanvasElement,
  getSettings: () => Settings,
) {
  const st = store.getState;
  const clamp = (c: Camera) => clampToPage(c, st());
  /** Double tap: a paper page fits its width (then its height); the infinite canvas zooms in about the tap. */
  const doubleTapCamera = (cam: Camera, tap: Vec2): Camera => {
    const s = st();
    if (s.page?.mode === "page") return clamp(doubleTapFit(cam, tap, s.viewport, sheetStack(s)));
    return zoomBy(cam, DOUBLE_TAP_ZOOM_FACTOR, tap, clamp);
  };
  const cache = new SnapshotCache(200);
  const sctx = staticCanvas.getContext("2d");
  const lctx = liveCanvas.getContext("2d");
  const theme = (): ThemeName => getSettings().theme;
  let dpr = window.devicePixelRatio || 1;
  let colors = surfaceColors();
  let accent = accentColor();
  let readout = readoutColors();
  let staticQueued = false;
  let liveQueued = false;
  /**
   * The selection has just emptied: the next live frame resets the canvas's backing store instead
   * of only clearing it. Such a frame erases the selection handles and often draws nothing else,
   * and iPadOS has left fragments of them on screen (a suspected WebKit repaint fault, not
   * confirmed); a fresh backing store cannot keep old pixels.
   */
  let liveReset = false;
  let rasterTimer: ReturnType<typeof setTimeout> | null = null;
  let snapTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  // Pointer interaction state.
  let mode: "none" | "draw" | "pan" | "tool" | "marker" = "none";
  /** Select-tool press on a tutor marker: where and with which tool (decided on up or move). */
  let markerPress: { p: Point; tool: "cursor" | "lasso"; points: Point[] } | null = null;
  let builder: StrokeBuilder | null = null;
  let liveEl: Element | null = null;
  /** Ink to shape for the stroke in progress, and the shape it snapped to (shown instead of it). */
  let snap: InkSnap | null = null;
  let snapShape: Element | null = null;
  /** Page mode: the sheet the stroke in progress belongs to. */
  let strokeSheet: Rect | undefined;
  let flash: { shape: RecognizedShape; until: number } | null = null;
  let flashTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPan: Vec2 = { x: 0, y: 0 };
  let pinchStart: PinchStart | null = null;
  /** The current touch pan, for swipe-to-turn: screen samples, camera at its start, and whether it
   * stayed a one-finger pan (a pinch or second finger rules it out). */
  let swipe: {
    samples: SwipeSample[];
    camera: Camera;
    oneFinger: boolean;
    /** The page follows this pan (a page turn): the camera rests, the offset is the turn's. */
    following: boolean;
    /** A second finger or a pinch ended the turn: this pan follows no more. */
    turnDropped: boolean;
    /** Sides whose neighbouring page picture was asked for. */
    asked: Set<-1 | 1>;
  } | null = null;

  /** A second finger landed or a pinch started: the pan is no page turn, and a page that followed goes back. */
  const dropTurn = (g: NonNullable<typeof swipe>) => {
    g.oneFinger = false;
    if (!g.following || g.turnDropped) return;
    g.turnDropped = true;
    g.following = false;
    void returnTurn(store);
  };

  /**
   * A one-finger pan past the sheet edge moves the whole page (a page turn that follows the finger).
   * True while the pan is such a turn: the camera then stays where the pan found it.
   */
  const followTurn = (g: NonNullable<typeof swipe>): boolean => {
    const s = st();
    if (!s.page || s.page.mode !== "page" || s.presenting || !g.oneFinger || g.turnDropped || reducedMotion()) return false;
    const running = turnOf(store);
    if (running && !g.following) return false; // a turn started by a key is still sliding
    const axis = axisOf(getSettings().pageTurn);
    const first = g.samples[0];
    const last = g.samples[g.samples.length - 1];
    let offset = followOffset({ x: last.x - first.x, y: last.y - first.y }, axis, g.following);
    const side = offset === 0 ? null : (Math.sign(offset) as -1 | 1);
    // Only towards a sheet edge that was in view when the pan started.
    if (side !== null && !canTurnAt(g.camera, s.page, s.viewport, side, axis, sheetStack(s))) offset = 0;
    if (offset === 0) {
      if (g.following) dragTurn(store, 0);
      return g.following;
    }
    if (!g.following) {
      g.following = true;
      beginTurn(store, axis);
    }
    s.setCamera(clamp(g.camera));
    const next = neighbourPage(pageDelta(offset));
    // Before the first page there is nothing: the page gives a little and springs back.
    if (!next) offset *= TURN_RESISTANCE;
    else if (side !== null && !g.asked.has(side)) {
      g.asked.add(side);
      const theme = getSettings().theme;
      const show = (image: HTMLCanvasElement) => {
        if (swipe === g || (turnOf(store) ?? { phase: "follow" }).phase !== "follow") setTurnImage(store, image, side);
      };
      if (next === "new") show(blankPreview(s.page, s.viewport, s.camera.z, theme));
      else void renderPagePreview(next, s.viewport, s.camera.z, turnAnchor(pageDelta(offset)), theme).then(show, () => {});
    }
    dragTurn(store, offset);
    return true;
  };
  /** Cancels a running pan fling. */
  let stopFling: (() => void) | null = null;
  /** The last one-finger tap of a panning finger (the first half of a double tap to zoom). */
  let fingerTap: FingerTap | null = null;
  /** Pointer type of the stroke in progress, and the last dot a drawing finger tapped (its tap and stroke id). */
  let drawPointer = "";
  let inkTap: { tap: FingerTap; id: string } | null = null;
  /** The last two-finger tap (the first half of a two-finger double tap: undo). */
  let twoFingerTap: FingerTap | null = null;
  /** True while our own commit updates the store (the element is already in the snapshot). */
  let committing = false;
  let sheetCount = 0;
  /** The pen stroke in progress takes part in tutor gestures (tap / double-tap / hold on ink). */
  let tutorStroke = false;
  /** The pen press that closed the tutor card (its stroke is kept unless it was a bare tap). */
  const dismissPress = createDismissPress();
  /** Group whose "couldn't check" marker the mouse hovers (its label is drawn). */
  let hoverGroup: string | null = null;
  /**
   * The ruler's edge the stroke or eraser drag in progress follows, frozen at pen-down (null when
   * unguided); the unit vector from the ruler's body towards that edge; and the eraser's first and
   * last points on it (for the length readout).
   */
  let guide: Line | null = null;
  let guideAway: Vec2 = { x: 0, y: 0 };
  let guideFrom: Vec2 | null = null;
  let guideTo: Vec2 | null = null;
  /** A guided pen stroke's points where the pen actually was (its tap tests are judged on these). */
  let guideRaw: Point[] = [];
  /** `pts` moved onto the guide (the same array when unguided). */
  const onGuide = <P extends Vec2>(pts: P[]): P[] => {
    const g = guide;
    return g ? pts.map((q) => projectOnLine(q, g)) : pts;
  };
  const startGuide = (line: Line, at: Vec2) => {
    const pose = st().ruler.pose;
    const ax = pose ? line.a.x - pose.x : 0;
    const ay = pose ? line.a.y - pose.y : 0;
    const n = Math.hypot(ax, ay) || 1;
    guide = line;
    guideAway = { x: ax / n, y: ay / n };
    guideFrom = at;
    guideTo = at;
    st().setRulerGuiding(true);
  };
  /** Every path that ends or abandons a stroke or eraser drag comes through here. */
  const endGuide = () => {
    if (guide === null) return;
    guide = null;
    guideFrom = null;
    guideTo = null;
    guideRaw = [];
    st().setRulerGuiding(false);
  };

  const ready = () => {
    const s = st();
    return s.loadedPageId === pageId && s.page !== null ? s : null;
  };

  /** Presenting with the black backdrop: the rect of the frame shown (the hole in the black), else null. */
  const presentHole = (): Rect | null => {
    const s = st();
    if (!s.presenting || !getSettings().presentBlackBackground) return null;
    const frame = s.orderedFrames()[s.presenting.index];
    return frame ? boxRect(frame) : null;
  };

  const paintScene = (ctx: SnapshotContext, el?: Element) => {
    const s = st();
    if (!s.page) return;
    if (!el) {
      const stack = sheetStack(s);
      sheetCount = stack.count;
      const bgPage = { mode: s.page.mode, width: stack.width, height: stack.height, count: stack.count };
      const clip = cache.worldClip();
      paintBackground(ctx, s.page.backgroundConfig, clip, bgPage, theme(), colors);
      // Presenting: the desk and paper around the frame shown go black (elements still draw on top).
      const hole = presentHole();
      if (hole) presentBackdrop(ctx, clip, hole, FRAME_RADIUS);
    } else if (!tools.hidden.has(el.id) && !(el.id === s.editingId && hasEditor(el.type))) {
      const shown = el.id === s.editingId && el.type === "shape" ? withShapeLabel(el, null) : el;
      drawDimmed(asCtx(ctx), dimOf(s), el.id, () => drawElement(asCtx(ctx), shown, { theme: theme(), zoomBucket: s.camera.z, pixelRatio: dpr, paper: colors.paper }));
    }
  };

  const rasterNow = () => {
    if (rasterTimer !== null) clearTimeout(rasterTimer);
    rasterTimer = null;
    const s = ready();
    if (!s) return;
    cache.ensure(s.viewport, s.camera, dpr);
    // Only what the bitmap can show: the clip is the viewport plus the snapshot margin, and index
    // bounds include stroke width. Pans within the margin blit; leaving it re-rasterises.
    const visible: Element[] = [];
    for (const id of store.spatialIndex().query(cache.worldClip())) {
      const el = s.elements.get(id);
      if (el) visible.push(el);
    }
    cache.rasterAll(renderOrder(visible), paintScene);
  };

  const drawStatic = () => {
    staticQueued = false;
    const s = ready();
    if (disposed || !s || !sctx) return;
    if (cache.ensure(s.viewport, s.camera, dpr)) {
      if (!cache.hasContent) rasterNow();
      else {
        if (rasterTimer !== null) clearTimeout(rasterTimer);
        rasterTimer = setTimeout(() => {
          rasterNow();
          requestStatic();
        }, RASTER_DEBOUNCE_MS);
      }
    }
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.fillStyle = presentHole() ? PRESENT_BACKDROP : s.page!.mode === "page" ? colors.desk : colors.paper;
    sctx.fillRect(0, 0, staticCanvas.width, staticCanvas.height);
    cache.blitTo(sctx, s.camera);
  };
  const requestStatic = () => {
    if (staticQueued) return;
    staticQueued = true;
    nextFrame(drawStatic);
  };

  const drawLive = () => {
    liveQueued = false;
    if (disposed || !lctx) return;
    if (liveReset) {
      liveReset = false;
      liveCanvas.width = liveCanvas.width; // assigning the width, even unchanged, resets the canvas
    }
    lctx.setTransform(1, 0, 0, 1, 0, 0);
    lctx.clearRect(0, 0, liveCanvas.width, liveCanvas.height);
    const c = st().camera;
    // Presenting: nothing but the page itself (no selection, guides, handles or tutor markers).
    if (st().presenting) return;
    if (liveEl) {
      lctx.setTransform(dpr * c.z, 0, 0, dpr * c.z, dpr * c.x, dpr * c.y);
      if (liveEl.type === "shape") drawElement(lctx, liveEl, { theme: theme(), zoomBucket: c.z });
      else renderStroke(lctx, liveEl, theme(), c.z);
    }
    if (guide) drawGuideReadout(c);
    if (flash && performance.now() < flash.until) drawSnapFlash(lctx, flash.shape, c, dpr, SNAP_FLASH_COLOR);
    const antsMove = tools.draw(lctx, c, dpr); // marching ants animate while selected
    drawAsked(c);
    // Tutor markers sit above the ink and below the DOM overlay; the ring turns while checking.
    const tutorMarkersNow = markersNow();
    const ringTurns = drawTutorMarkers(lctx, tutorMarkersNow, c, dpr, theme(), performance.now());
    const hovered = hoverGroup ? tutorMarkersNow.find((m) => m.groupId === hoverGroup) : undefined;
    if (hovered) drawTutorTip(lctx, hovered, c, dpr);
    if (antsMove || ringTurns) requestLive();
  };
  /** The length of the guided stroke (or eraser drag) in progress, beside its end on the far side from the ruler. */
  const drawGuideReadout = (c: Camera) => {
    const g = guide;
    if (!lctx || !g) return;
    let from: Vec2 | null = null;
    let to: Vec2 | null = null;
    // A stroke shows the length it will be committed with; the eraser's drag never snaps.
    let snap: GuidedSnap = { step: 0, minLength: 0 };
    if (mode === "draw" && builder) {
      const pts = builder.points();
      from = pts[0] ?? null;
      to = pts[pts.length - 1] ?? null;
      snap = guidedSnap();
    } else if (mode === "tool") {
      from = guideFrom;
      to = guideTo;
    }
    if (!from || !to) return;
    const text = formatLength(Math.abs(finalGuidedLength([from, to], g, snap)), getSettings().rulerUnits);
    const end = worldToScreen(c, to);
    drawLengthReadout(lctx, { x: end.x + guideAway.x * READOUT_OFFSET_PX, y: end.y + guideAway.y * READOUT_OFFSET_PX }, text, dpr, readout);
  };
  /**
   * The length snap of the guided stroke in progress: none for a still press or a stroke across the
   * ruler (shorter than the hold slop), and in page mode none that would end off the stroke's sheet.
   */
  const guidedSnap = (): GuidedSnap => {
    const sheet = strokeSheet;
    return {
      step: lengthSnapUnits(getSettings().rulerLengthSnap),
      minLength: HOLD_SLOP_PX / st().camera.z,
      fits: sheet ? (end) => inRect(end, sheet) : undefined,
    };
  };
  const run = runOf(store);
  /** The study run's current cover, outlined just outside its bounds. */
  const drawAsked = (c: Camera) => {
    const r = run?.getState();
    const id = r && isActive(r) ? current(r) : undefined;
    const el = id === undefined || !ready() ? undefined : st().elements.get(id);
    if (!lctx || !el || el.deletedAt) return;
    const b = elementBounds(el);
    const half = ASKED_OUTLINE_PX / 2;
    lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    lctx.strokeStyle = accent;
    lctx.lineWidth = ASKED_OUTLINE_PX;
    lctx.strokeRect(b.x * c.z + c.x - half, b.y * c.z + c.y - half, b.width * c.z + ASKED_OUTLINE_PX, b.height * c.z + ASKED_OUTLINE_PX);
  };
  const requestLive = () => {
    if (liveQueued) return;
    liveQueued = true;
    nextFrame(drawLive);
  };
  const setLive = (points: Point[] | null) => {
    const s = st();
    liveEl = snapShape ?? (points && points.length > 0 ? strokeElement(points, { pageId, preset: s.preset }, "live", "") : null);
    requestLive();
  };

  // Tutor: markers from this pane's tutor view, and the gestures that open the card or Ask.
  const pane = paneOfStore(store);
  const { gestures: tutor, markers: markersNow } = createTutorInk({ store, pageId, pane, getSettings });

  const covers = coverTargetOf(store);
  const tools = createToolController({
    store,
    el: liveCanvas,
    requestLive,
    invalidate: () => {
      cache.invalidate();
      requestStatic();
    },
    renderElement: (ctx, el) =>
      drawDimmed(ctx, dimOf(st()), el.id, () => drawElement(ctx, el, { theme: theme(), zoomBucket: st().camera.z, paper: colors.paper })),
    getSettings,
    replay: replayTapOf(store),
    markers: markerTargetOf(store),
    covers,
  });

  const resize = () => {
    const r = host.getBoundingClientRect();
    const width = Math.max(1, Math.round(r.width));
    const height = Math.max(1, Math.round(r.height));
    dpr = window.devicePixelRatio || 1;
    for (const c of [staticCanvas, liveCanvas]) {
      c.width = Math.round(width * dpr);
      c.height = Math.round(height * dpr);
      c.style.width = `${width}px`;
      c.style.height = `${height}px`;
    }
    st().setViewport({ width, height });
    requestStatic();
    requestLive();
  };

  /** Append `el` to the snapshot and add it through `apply` (default: as a new element). */
  const commit = (el: Element, apply: () => void = () => st().addElement(el)) => {
    // Covers sort above all other content, but an appended element lands on top of the bitmap: ink
    // written across a cover needs a full raster (which orders it below the cover) instead.
    const overCover =
      !isCover(el) &&
      store
        .spatialIndex()
        .query(elementBounds(el))
        .some((id) => {
          const other = st().elements.get(id);
          return other !== undefined && !other.deletedAt && isCover(other);
        });
    if (overCover) cache.invalidate();
    else
      cache.append((ctx) =>
        el.type === "stroke"
          ? renderStroke(asCtx(ctx), el, theme(), st().camera.z)
          : drawElement(asCtx(ctx), el, { theme: theme(), zoomBucket: st().camera.z, paper: colors.paper }),
      );
    committing = true;
    try {
      apply();
    } finally {
      committing = false;
    }
    requestStatic();
  };

  const penInk = createPenInkHaptics(liveCanvas);
  const onSnap = (r: RecognizedShape) => {
    penInk.click();
    snapShape = snapShapeElement(r, st().preset, pageId, "live", "", getSettings().perfectShapesFill);
    flash = { shape: r, until: performance.now() + SNAP_FLASH_MS };
    if (flashTimer !== null) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashTimer = null;
      flash = null;
      requestLive();
    }, SNAP_FLASH_MS);
    setLive(null);
  };

  /** Scribble to erase: when the finished pen stroke is a scribble over ink, erase that instead. */
  const scribbleErased = (raw: readonly Point[]): boolean => {
    const s = st();
    const cfg = getSettings();
    if (!cfg.scribbleToErase || s.preset.type === "highlighter" || s.preset.type === "cover") return false;
    if (!isScribbleGesture(raw, s.camera.z, cfg.scribbleEraseSensitivity).scribble) return false;
    const hits = scribbleHits(s.elements, store.spatialIndex(), raw, s.camera.z);
    if (hits.length === 0) return false; // over empty paper it is just ink
    s.scribbleErase(hits);
    return true;
  };

  const endStroke = () => {
    penInk.stop();
    snap?.cancel();
    snap = null;
    snapShape = null;
    endGuide();
  };

  /** All the stroke's points stayed within the hold slop of the first, and it was lifted within a tap's time. */
  const isTapStroke = (raw: readonly Point[], upAt: number): boolean => {
    if (raw.length === 0 || upAt - raw[0].timestamp > TAP_MS) return false;
    const cam = st().camera;
    const first = worldToScreen(cam, raw[0]);
    return raw.every((q) => {
      const at = worldToScreen(cam, q);
      return Math.hypot(at.x - first.x, at.y - first.y) <= HOLD_SLOP_PX;
    });
  };

  const adapter = createPointerAdapter(
    liveCanvas,
    {
      onDown(p, info) {
        stopFling?.();
        stopFling = null;
        const s = ready();
        if (!s) return;
        const dismissing = consumeDismissDown();
        const { tool, temp } = pointerTool(s.tool, s.panHold, info, getSettings());
        // Presenting: only panning (Space or a pen pan button); every other press does nothing.
        if (s.presenting && tool !== "pan") {
          mode = "none";
          return;
        }
        // This press closed the tutor card. With a select tool it only dismisses; a pen stroke is
        // kept (ink always wins) and only a bare tap's dot is dropped on pen-up.
        if (dismissing && !isInkTool(tool)) {
          mode = "none";
          return;
        }
        if (temp) s.pushTempTool(temp);
        if (tool === "pan") {
          mode = "pan";
          lastPan = worldToScreen(s.camera, p);
          return;
        }
        // The ruler: a press in an edge band with an ink tool (a stroke cover, not a box) or the
        // eraser follows that edge's line, as it is now, for the whole stroke.
        const guided =
          tool === "eraser" || (isInkTool(tool) && !(tool === "cover" && coverBoxActive(s))) ? guideFor(s.ruler, s.camera, s.viewport, p) : null;
        if (!isInkTool(tool)) {
          // A press on a tutor marker: a tap opens its card (on up), a drag selects as usual.
          if ((tool === "cursor" || tool === "lasso") && tutor.selectDown(p, worldToScreen(s.camera, p))) {
            mode = "marker";
            markerPress = { p, tool, points: [] };
            return;
          }
          mode = tool === "none" ? "none" : "tool";
          if (mode === "tool" && guided) {
            const at = projectOnLine(p, guided);
            startGuide(guided, at);
            tools.down(at, tool);
          } else if (mode === "tool") tools.down(p, tool);
          return;
        }
        // A box cover is dragged out like a shape (the tool controller owns the gesture).
        if (tool === "cover" && coverBoxActive(s)) {
          mode = "tool";
          tools.down(p, "cover-box");
          return;
        }
        // Perfect shapes: the selected shape is edited by its handles with the pen itself; a press
        // anywhere else lets go of it and draws.
        if (s.autoShapes && s.selection.size > 0) {
          if (tools.editDown(p)) {
            mode = "tool";
            return;
          }
          s.select([]);
        }
        // Page mode: strokes belong to the sheet they start on and end where they leave it; the desk
        // around the sheets draws nothing. A guided stroke starts where the press lands on the guide.
        const start = guided ? projectOnLine(p, guided) : p;
        const sheet = s.page?.mode === "page" ? sheetRectAt(sheetStack(s), start) : undefined;
        if (sheet === null) {
          mode = "none";
          return;
        }
        // No tutor gestures (double-tap, hold, marker tap) for the press that closed the card, nor
        // for a stroke along the ruler.
        tutorStroke = !guided && !dismissing && s.preset.type !== "highlighter" && s.preset.type !== "cover";
        if (dismissing) dismissPress.down(worldToScreen(s.camera, p));
        const abortForAsk = () => {
          // Held still on ink: the stroke becomes "Ask the tutor" (nothing is drawn).
          endStroke();
          builder = null;
          mode = "none";
          setLive(null);
        };
        if (tutorStroke) tutor.inkDown(p, worldToScreen(s.camera, p), abortForAsk);
        if (!s.beginStroke()) {
          // Page full: the editor route shows a toast when limitReached flips.
          tutor.cancel();
          dismissPress.cancel();
          tutorStroke = false;
          mode = "none";
          return;
        }
        const set = getSettings();
        mode = "draw";
        if (guided) {
          startGuide(guided, start);
          guideRaw = [p];
        }
        tools.replayTap.down(p, tool); // a quick tap on a replayed note seeks instead (pen-up)
        penInk.start(info.pointerType);
        strokeSheet = sheet ?? undefined;
        drawPointer = info.pointerType;
        // Along the ruler the stroke is already straight: no straight-line or shape snapping.
        const straight = !guided && (s.straightLines || info.shiftKey);
        builder = createStrokeBuilder({
          pageId,
          preset: s.preset,
          zoom: s.camera.z,
          stabilization: set.strokeStabilization,
          nibFlatness: set.fountainPenNibFlatness,
          clampRect: sheet,
          straight,
          guided: guided !== null,
        });
        // Perfect-shapes mode: every stroke is recognised on pen-up, whatever the ink-to-shape settings.
        // Perfect shapes: the highlighter and a stroke cover too (each stays its own ink).
        const snapping = s.autoShapes || inkSnapAllowed(s.preset.type, set);
        snap = !guided && !straight && snapping
          ? createInkSnap({
              dwellMs: Math.min(2000, Math.max(300, set.inkToShapeDwellMs)),
              snapsOnRelease: s.autoShapes || set.inkToShapeSnapsOnRelease,
              zoom: s.camera.z,
              slopPx: dwellSlopFor(info.pointerType),
              points: () => builder?.points() ?? [],
              onSnap,
              onAdjust: (r) => {
                snapShape = snapShapeElement(r, st().preset, pageId, "live", "", getSettings().perfectShapesFill);
                setLive(null);
              },
            })
          : null;
        setLive(builder.push([start]));
        snap?.down(p);
      },
      onMove(points, predicted) {
        if (mode === "pan") {
          const s = st();
          const scr = worldToScreen(s.camera, points[points.length - 1]);
          s.setCamera(dragPan(s.camera, scr.x - lastPan.x, scr.y - lastPan.y, clamp));
          lastPan = scr;
        } else if (mode === "draw" && builder) {
          builder.push(onGuide(points));
          if (guide) guideRaw.push(...points);
          if (points.length > 0) {
            const last = points[points.length - 1];
            snap?.move(strokeSheet ? { ...last, ...clampToRect(last, strokeSheet) } : last);
          }
          if (tutorStroke && points.length > 0) tutor.inkMove(worldToScreen(st().camera, points[points.length - 1]));
          if (dismissPress.active() && points.length > 0) dismissPress.move(worldToScreen(st().camera, points[points.length - 1]));
          if (points.length > 0) tools.replayTap.move(points[points.length - 1]);
          if (!snapShape) setLive(builder.preview(onGuide(predicted)));
        } else if (mode === "tool") {
          const pts = onGuide(points);
          tools.move(pts);
          if (guide && pts.length > 0) {
            guideTo = pts[pts.length - 1];
            requestLive(); // the length readout follows the eraser
          }
        } else if (mode === "marker" && markerPress && points.length > 0) {
          markerPress.points.push(...points);
          if (tutor.selectMove(worldToScreen(st().camera, points[points.length - 1]))) {
            // Dragged off the marker: a normal selection gesture from where it started, replaying
            // every point since the press (the lasso keeps its full outline).
            mode = "tool";
            tools.down(markerPress.p, markerPress.tool);
            tools.move(markerPress.points);
          }
        }
      },
      onUp(p) {
        if (mode === "draw" && builder) {
          const line = guide;
          builder.push(line ? [projectOnLine(p, line)] : [p]);
          const shape = snap?.up() ?? null;
          const raw = builder.points();
          const pts = line ? finishGuided(builder.finish(), line, guidedSnap()) : builder.finish();
          // Tap tests are judged where the pen actually was, not on its projection onto the ruler.
          if (line) guideRaw.push(p);
          const press = line ? guideRaw : raw;
          const stroke = pts.length > 0 ? strokeElement(pts, { pageId, preset: st().preset }) : null;
          // Committed at once, except a tap on a marker's blank area (opens its card) or the second
          // tap of a double-tap on ink (opens Ask); see createTutorGestures.
          if (dismissPress.active()) dismissPress.move(worldToScreen(st().camera, p));
          const dismissed = dismissPress.up();
          // A replay tap on a note seeks the audio; it neither selects a shape nor leaves a dot.
          const seeked = tools.replayTap.up(p) !== null;
          // Perfect shapes: a tap on a shape's outline selects it (its handles show) instead of leaving a dot.
          const picked = !seeked && st().autoShapes && !shape && dismissed !== "discard" && isTapStroke(press, p.timestamp) && tools.tapSelect(press[0]);
          const t = seeked || dismissed === "discard" || picked ? "discard" : tutorStroke && !shape ? tutor.inkUp(stroke?.id) : "commit";
          // A finger that draws: two quick taps zoom in instead of leaving two dots (the first dot is
          // taken back).
          let tap: FingerTap | null = null;
          let zoomed = false;
          if (drawPointer === "touch" && !shape && t === "commit" && press.length > 0 && getSettings().doubleTapZoom) {
            const cam = st().camera;
            const first = worldToScreen(cam, press[0]);
            let travel = 0;
            for (const q of press) {
              const at = worldToScreen(cam, q);
              travel = Math.max(travel, Math.hypot(at.x - first.x, at.y - first.y));
            }
            tap = gestureTapOf({ x: first.x, y: first.y, t: press[0].timestamp }, p.timestamp, travel);
            if (tap && inkTap && isFingerDoubleTap(inkTap.tap, tap)) {
              zoomed = true;
              if (st().elements.has(inkTap.id)) st().undo();
              stopFling = animateCamera(store, doubleTapCamera(cam, tap));
            }
          }
          inkTap = tap && stroke && !zoomed && t === "commit" ? { tap, id: stroke.id } : null;
          if (stroke && t === "commit" && !zoomed) {
            if (shape) {
              const el = snapShapeElement(shape, st().preset, pageId, crypto.randomUUID(), new Date().toISOString(), getSettings().perfectShapesFill);
              let added = false;
              commit(el, () => {
                added = st().replaceStrokeWithShape(stroke, el);
              });
              // A straightened line/arrow offers its end caps next to the end point.
              if (added && (el.shapeType === "line" || el.shapeType === "arrow") && getSettings().lineCapsPopover) openLineCaps(store, el.id);
            } else if (line || !scribbleErased(raw)) commit(stroke); // a stroke along the ruler is never a scribble
          }
        } else if (mode === "tool") tools.up(guide ? projectOnLine(p, guide) : p);
        else if (mode === "marker") tutor.selectUp();
        markerPress = null;
        if (tutorStroke) tutor.cancel(); // a snapped shape or an aborted stroke: clear any hold
        tutorStroke = false;
        endStroke();
        builder = null;
        mode = "none";
        st().popTempTool();
        setLive(null);
      },
      onCancel() {
        if (mode === "tool") tools.cancel();
        tools.replayTap.cancel();
        dismissPress.cancel();
        tutor.cancel();
        tutorStroke = false;
        markerPress = null;
        st().popTempTool();
        endStroke();
        builder = null;
        mode = "none";
        setLive(null);
      },
      onPanStart(at, timeStamp) {
        stopFling?.();
        stopFling = null;
        swipe = { samples: [{ x: at.x, y: at.y, t: timeStamp }], camera: st().camera, oneFinger: true, following: false, turnDropped: false, asked: new Set() };
      },
      onPan(dx, dy, info) {
        const s = st();
        if (swipe) {
          if (info.fingers > 1) dropTurn(swipe);
          const last = swipe.samples[swipe.samples.length - 1];
          swipe.samples.push({ x: last.x + dx, y: last.y + dy, t: info.timeStamp });
          if (followTurn(swipe)) return;
        }
        s.setCamera(dragPan(s.camera, dx, dy, clamp));
      },
      onPanEnd(end) {
        const g = swipe;
        swipe = null;
        const s = st();
        if (g?.following) {
          // The page followed the finger: it slides on to the neighbouring page, or back.
          fingerTap = null;
          twoFingerTap = null;
          const turn = turnOf(store);
          if (!turn || turn.phase !== "follow") return;
          const last = g.samples[g.samples.length - 1];
          const flick = detectSwipe([...g.samples, { x: last.x, y: last.y, t: end.timeStamp }], {}, turn.axis);
          const delta = pageDelta(turn.offset);
          const ok = !end.cancelled && !end.drewMeanwhile && turn.offset !== 0 && neighbourPage(delta) !== null;
          if (ok && turnEnds(turn.offset, turn.axis === "x" ? s.viewport.width : s.viewport.height, flick) === "complete") {
            void completeTurn(store, Math.sign(turn.offset) as -1 | 1, turn.axis === "x" ? s.viewport.width : s.viewport.height, () => turnPage(delta));
          } else void returnTurn(store);
          return;
        }
        // A cancelled contact or one that rested while the pen wrote is never a page turn.
        if (!g || end.cancelled || end.drewMeanwhile || !s.page || s.presenting) {
          fingerTap = null;
          twoFingerTap = null;
          return;
        }
        if (end.fingers === 2) {
          // Two quick two-finger taps undo the last action.
          fingerTap = null;
          const tap2 = gestureTapOf(g.samples[0], end.timeStamp, end.travel);
          const double2 = tap2 !== null && isFingerDoubleTap(twoFingerTap, tap2, TWO_FINGER_DOUBLE_TAP_PX);
          twoFingerTap = double2 ? null : tap2;
          if (double2 && getSettings().twoFingerDoubleTapUndo) {
            s.setCamera(clamp(g.camera)); // the taps themselves must not leave the view nudged
            s.undo();
          }
          return;
        }
        twoFingerTap = null;
        if (!g.oneFinger) {
          fingerTap = null;
          return;
        }
        const tap = fingerTapOf(g.samples, end.timeStamp);
        // A finger's tap outside the selection drops it (a text box being edited keeps its editor).
        if (tap && s.selection.size > 0 && s.editingId === null) {
          const b = selectionBounds(s.elements, s.selection);
          if (!b || !rectContains(b, screenToWorld(s.camera, tap), HIT_SLOP_PX / s.camera.z)) s.select([]);
        }
        // A finger's tap on a cover peeks under it (or covers it again); it starts no double-tap zoom.
        if (tap && s.tool !== "eraser" && s.tool !== "cursor" && s.tool !== "lasso") {
          const at = screenToWorld(s.camera, tap);
          const id = hitTest(store.spatialIndex(), s.elements, at, HIT_SLOP_PX / s.camera.z);
          if (id && covers.isMarker(id)) {
            covers.open(id);
            fingerTap = null;
            return;
          }
        }
        // Two quick taps of a panning finger zoom in about the spot tapped.
        const double = tap !== null && isFingerDoubleTap(fingerTap, tap);
        fingerTap = double ? null : tap;
        if (double && tap && getSettings().doubleTapZoom) {
          stopFling = animateCamera(store, doubleTapCamera(s.camera, tap)); // a new touch stops it
          return;
        }
        // The lift time closes the gesture: a flick followed by a hold fails the time window.
        const velocity = releaseVelocity(g.samples, end.timeStamp);
        const last = g.samples[g.samples.length - 1];
        g.samples.push({ x: last.x, y: last.y, t: end.timeStamp });
        // A leftward swipe (-1) turns to the next page, a rightward one to the previous page.
        const axis = axisOf(getSettings().pageTurn);
        const dir = detectSwipe(g.samples, {}, axis);
        if (dir !== null && canTurnAt(g.camera, s.page, s.viewport, dir, axis, sheetStack(s))) {
          void turnPage(dir === -1 ? 1 : -1);
          return;
        }
        stopFling = startFling(
          velocity,
          cameraFlingApply(
            () => st().camera,
            (n) => st().setCamera(n),
            (c, dx, dy) => dragPan(c, dx, dy, clamp),
            () => ready() !== null,
          ),
        );
      },
      onPinch(g) {
        if (swipe) dropTurn(swipe);
        const s = st();
        if (g.phase === "start") pinchStart = { camera: s.camera, mid: g.mid, dist: g.dist };
        else if (g.phase === "end") pinchStart = null;
        else if (pinchStart) s.setCamera(clamp(pinchCamera(pinchStart, g.mid, g.dist)));
      },
    },
    {
      get palmRejection() {
        return getSettings().palmRejection as PalmRejection;
      },
      get fingerAction() {
        return getSettings().fingerAction;
      },
      get pinchToZoom() {
        return getSettings().pinchToZoom;
      },
      getCamera: () => st().camera,
    },
  );

  const onWheel = (e: WheelEvent) => {
    stopFling?.();
    stopFling = null;
    e.preventDefault();
    const s = ready();
    if (!s) return;
    const r = host.getBoundingClientRect();
    const focus = { x: e.clientX - r.left, y: e.clientY - r.top };
    s.setCamera(applyWheel(s.camera, e, focus, getSettings().scrollBehavior, clamp));
    if (snapTimer !== null) clearTimeout(snapTimer);
    snapTimer = setTimeout(() => st().setCamera(clamp(st().camera)), SNAP_BACK_MS);
  };

  // WebKit (macOS trackpad) reports a pinch as gesture events with a running scale, not as Ctrl+wheel.
  let gestureScale = 1;
  const onGestureStart = (e: Event) => {
    e.preventDefault();
    gestureScale = 1;
  };
  const onGestureChange = (e: Event) => {
    e.preventDefault();
    const g = e as Event & { scale?: number; clientX?: number; clientY?: number };
    const s = ready();
    if (!s || !getSettings().pinchToZoom || typeof g.scale !== "number" || !(g.scale > 0)) return;
    stopFling?.();
    stopFling = null;
    const r = host.getBoundingClientRect();
    const focus = { x: (g.clientX ?? r.left + r.width / 2) - r.left, y: (g.clientY ?? r.top + r.height / 2) - r.top };
    s.setCamera(zoomBy(s.camera, g.scale / gestureScale, focus, clamp));
    gestureScale = g.scale;
  };

  const unsubscribe = store.subscribe((s, prev) => {
    if (s.editingId !== prev.editingId) cache.invalidate(); // the edited element is left to its DOM editor
    if (s.elements !== prev.elements || s.page !== prev.page || s.loadedPageId !== prev.loadedPageId || s.editingId !== prev.editingId) {
      const own = committing && s.page === prev.page;
      // A commit that adds a page-mode sheet also needs a fresh background.
      if (!own || (s.page?.mode === "page" && sheetStack(s).count !== sheetCount)) cache.invalidate();
      requestStatic();
    }
    if (s.camera !== prev.camera || s.viewport !== prev.viewport) {
      requestStatic();
      requestLive();
    }
    if (prev.selection.size > 0 && s.selection.size === 0) liveReset = true;
    if (s.selection !== prev.selection || s.guides !== prev.guides || s.tool !== prev.tool || s.tempTool !== prev.tempTool) requestLive();
    if (s.presenting !== prev.presenting) {
      // The backdrop hole moved (or the presentation started / ended): repaint the background.
      if (getSettings().presentBlackBackground) cache.invalidate();
      requestStatic();
      requestLive();
    }
    if (s.replayDim !== prev.replayDim || s.revealed !== prev.revealed) {
      cache.invalidate();
      requestStatic();
      requestLive();
    }
    if (s.panHold !== prev.panHold) host.classList.toggle("is-panning", s.panHold);
    if (s.tool !== prev.tool) host.dataset.tool = s.tool;
  });
  host.dataset.tool = st().tool;
  // Tutor state or marker settings changed: redraw the live layer only (never the snapshot).
  const unsubscribeTutor = useTutorViews.subscribe((s, prev) => {
    if (s.views[pane] !== prev.views[pane]) requestLive();
  });
  const unsubscribeSettings = useSettingsStore.subscribe((s, prev) => {
    if (s.settings !== prev.settings) requestLive();
    if (st().presenting && s.settings.presentBlackBackground !== prev.settings.presentBlackBackground) {
      cache.invalidate();
      requestStatic();
    }
  });
  const unsubscribeAiStatus = useAiStatus.subscribe(() => requestLive());
  // The study run moved to another cover (or ended): the outline follows.
  const unsubscribeRun = run?.subscribe((s, prev) => {
    if (s.phase !== prev.phase || s.index !== prev.index || s.queue !== prev.queue) requestLive();
  });
  const unsubscribeSnapshots = boxSnapshots.subscribe(() => {
    cache.invalidate();
    requestStatic();
  });

  host.addEventListener("wheel", onWheel, { passive: false });
  // Only on macOS: on iPadOS the same events also fire for fingers, which the pointer adapter already pinches with.
  if (platformOs() === "macos") {
    host.addEventListener("gesturestart", onGestureStart);
    host.addEventListener("gesturechange", onGestureChange);
  }
  // Mouse hover over a "couldn't check" marker shows its label (pen and touch get the tap instead).
  const onHover = (e: PointerEvent) => {
    if (e.pointerType !== "mouse" || e.buttons !== 0 || st().presenting) return;
    const r = host.getBoundingClientRect();
    const s = st();
    const m = hitTutorMarker(markersNow(), screenToWorld(s.camera, { x: e.clientX - r.left, y: e.clientY - r.top }), s.camera.z, 0);
    const id = m?.kind === "unchecked" ? m.groupId : null;
    if (id !== hoverGroup) {
      hoverGroup = id;
      requestLive();
    }
  };
  const onHoverLeave = () => {
    if (hoverGroup === null) return;
    hoverGroup = null;
    requestLive();
  };
  host.addEventListener("pointermove", onHover);
  host.addEventListener("pointerleave", onHoverLeave);
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(host);
  else window.addEventListener("resize", resize);
  resize();
  void st().loadPage(pageId);
  void mindmapFontsReady?.then(() => {
    if (disposed) return;
    cache.invalidate();
    requestStatic();
    requestLive();
  });

  return {
    /** Theme or token change: re-read colours and re-rasterise. */
    restyle() {
      colors = surfaceColors();
      accent = accentColor();
      readout = readoutColors();
      cache.invalidate();
      requestStatic();
      requestLive();
    },
    dispose() {
      tutor.dispose();
      endGuide();
      disposed = true;
      stopFling?.();
      stopFling = null;
      // The page went away under a finger that held it: nothing is left to follow.
      if (turnOf(store)?.phase === "follow") clearTurn(store);
      swipe = null;
      adapter();
      penInk.dispose();
      tools.dispose();
      unsubscribe();
      unsubscribeTutor();
      unsubscribeSettings();
      unsubscribeAiStatus();
      unsubscribeRun?.();
      // The run is the pane's but asks on this canvas: with the canvas gone (editor left, page
      // closed) it is over, rather than coming back later on a page it no longer matches.
      run?.getState().end();
      unsubscribeSnapshots();
      ro?.disconnect();
      window.removeEventListener("resize", resize);
      host.removeEventListener("wheel", onWheel);
      host.removeEventListener("gesturestart", onGestureStart);
      host.removeEventListener("gesturechange", onGestureChange);
      host.removeEventListener("pointermove", onHover);
      host.removeEventListener("pointerleave", onHoverLeave);
      if (rasterTimer !== null) clearTimeout(rasterTimer);
      if (snapTimer !== null) clearTimeout(snapTimer);
      if (flashTimer !== null) clearTimeout(flashTimer);
      snap?.cancel();
      void elementsQueue.flushAll();
    },
    stats: cache.stats,
  };
}

export default function CanvasView({ pageId, store = useEditorStore }: { pageId: string; store?: EditorStore }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const staticRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<ReturnType<typeof createEngine> | null>(null);
  const theme = useSettingsStore((s) => s.settings.theme);
  const invertImages = useSettingsStore((s) => s.settings.invertImagesInDarkMode);

  useEffect(() => {
    const host = hostRef.current;
    const sc = staticRef.current;
    const lc = liveRef.current;
    if (!host || !sc || !lc) return;
    const engine = createEngine(store, pageId, host, sc, lc, () => useSettingsStore.getState().settings);
    engineRef.current = engine;
    const detachDropPaste = attachDropPaste(host, store);
    return () => {
      detachDropPaste();
      engine.dispose();
      engineRef.current = null;
    };
  }, [pageId, store]);

  useEffect(() => {
    engineRef.current?.restyle();
  }, [theme, invertImages]);

  return (
    <>
      <div ref={hostRef} className="canvas-view" data-testid="canvas-view">
        <canvas ref={staticRef} className="canvas-layer" />
        <canvas ref={liveRef} className="canvas-layer canvas-live" />
      </div>
      <MediaLayer store={store} />
      <ZoomIndicator store={store} />
      <LineCapsPopover store={store} />
      <ConnectorLabelPopover store={store} />
    </>
  );
}
