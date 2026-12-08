import { useEffect, useRef } from "react";
import { useNavigate, useParams } from "react-router";
import i18n from "../i18n";
import { closeThisWindow, isPageWindow, setThisWindowTitle } from "../ipc/windows";
import CanvasView from "../canvas/CanvasView";
import { PageTurnOverlay, PanePage } from "../canvas/PageTurnOverlay";
import PageSettingsDialog from "../components/PageSettingsDialog";
import SelectionBar from "../components/SelectionBar";
import Sidebar from "../components/Sidebar";
import TabBar from "../components/TabBar";
import Toolbar from "../components/Toolbar";
import TopBar from "../components/TopBar";
import OverlayLayer from "../overlay/OverlayLayer";
import { preloadBoxEditors } from "../overlay/boxEditors";
import { runEditorShortcut, startNewTab } from "../keys/editorCommands";
import { ignoredInPageWindow } from "../keys/modalGuard";
import { bindLiveShortcuts } from "../keys/shortcuts";
import { useChromeStore } from "../stores/chrome";
import { editorForPane, useFocusedEditor } from "../stores/focusedEditor";
import type { EditorStore } from "../stores/editor";
import PresentationBar from "../components/PresentationBar";
import FrameOrderPanel from "../components/FrameOrderPanel";
import { useNotebookStore } from "../stores/notebook";
import { watchPageLimit } from "../stores/pageLimit";
import { useSettingsStore } from "../stores/settings";
import { useDock } from "../components/DockPopover";
import { focusedPageId, useTabsStore, type PaneIndex } from "../stores/tabs";
import { watchThumbnails } from "../thumbnails";
import TutorController from "../tutor/TutorController";
import { disposeAll, disposeClosedPages } from "../code/runtime";
import { replayForPane, watchPaneReplays } from "../recording/panes";
import ReplayBar from "../recording/ReplayBar";
import { runForPane, runOf } from "../covers/panes";
import { takeRun } from "../covers/pendingRun";
import StudyBar from "../covers/StudyBar";
import RulerLayer from "../ruler/RulerLayer";
import OriginLabels from "../overlay/OriginLabels";

const closePaperPicker = () => useChromeStore.getState().setPaperPickerOpen(false);

/** A pane's DOM overlays (box editors), hidden while that pane presents. */
function PaneOverlay({ store }: { store: EditorStore }) {
  const presenting = store((s) => s.presenting !== null);
  return presenting ? null : <OverlayLayer store={store} />;
}

export default function Editor() {
  const { pageId } = useParams();
  // `?window=1`: this page has its own window. No sidebar, no tabs; closing the window is the exit.
  const pageWindow = isPageWindow();
  const pageTitle = useNotebookStore((s) => s.tree.pages.find((p) => p.id === pageId)?.title);
  const navigate = useNavigate();
  const tab = useTabsStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const pageSettingsFor = useChromeStore((s) => s.pageSettingsFor);
  const settingsPage = useNotebookStore((s) => s.tree.pages.find((p) => p.id === pageSettingsFor));
  const paperPickerOpen = useChromeStore((s) => s.paperPickerOpen);
  const focusedId = useTabsStore((s) => focusedPageId(s));
  const paperPage = useNotebookStore((s) => (paperPickerOpen ? s.tree.pages.find((p) => p.id === focusedId) : undefined));
  // Nothing focused (last tab closed): drop the request so the picker does not pop up later.
  useEffect(() => {
    if (paperPickerOpen && (!focusedId || !paperPage)) closePaperPicker();
  }, [paperPickerOpen, focusedId, paperPage]);
  const dock = useDock();
  const leftHanded = useSettingsStore((s) => s.settings.handedness) === "left";
  // The focused pane presents: the chrome that acts on it (top bar, toolbar, selection bar) hides.
  const presenting = useFocusedEditor()((s) => s.presenting !== null);

  // The URL names a page: make sure a tab shows it.
  useEffect(() => {
    if (pageId) useTabsStore.getState().openPage(pageId);
  }, [pageId]);

  // "Test" on the recall view asked for a run here: start it once the page that opened is loaded
  // (the run needs its covers). The request is kept in a ref so StrictMode's second effect pass
  // still finds it.
  const requested = useRef<string | null>(null);
  useEffect(() => {
    if (!pageId) return;
    if (requested.current !== pageId && takeRun(pageId)) requested.current = pageId;
    if (requested.current !== pageId) return;
    const tabs = useTabsStore.getState();
    const active = tabs.tabs.find((t) => t.id === tabs.activeTabId);
    const focused = active?.panes[active.focusedPaneIndex];
    const index = focused?.pageId === pageId ? active!.focusedPaneIndex : (active?.panes.findIndex((p) => p.pageId === pageId) ?? -1);
    if (index < 0) return;
    const editor = editorForPane(index as PaneIndex);
    // The pane's store may still hold this page from before (the editor was left and entered again):
    // that copy is about to be reloaded, so only a load seen after a not-loaded state counts.
    let reloading = editor.getState().loadedPageId !== pageId;
    const tryStart = (s: ReturnType<EditorStore["getState"]>) => {
      if (s.pageId !== pageId || s.loadedPageId !== pageId) {
        reloading = true;
        return false;
      }
      if (!reloading) return false;
      requested.current = null;
      runOf(editor)?.getState().start();
      return true;
    };
    if (tryStart(editor.getState())) return;
    const unsub = editor.subscribe((s) => {
      if (tryStart(s)) unsub();
    });
    return unsub;
  }, [pageId]);

  // The URL follows the focused page of the active tab; closing the last tab leaves the editor.
  useEffect(
    () =>
      useTabsStore.subscribe((s, prev) => {
        const next = focusedPageId(s);
        if (next === focusedPageId(prev)) return;
        if (pageWindow) {
          // The page was deleted: its window has nothing left to show.
          if (next === null) closeThisWindow();
          else navigate(`/edit/${next}?window=1`, { replace: true });
          return;
        }
        navigate(next === null ? "/" : `/edit/${next}`, { replace: true });
      }),
    [navigate, pageWindow],
  );

  // A page window is titled after its page (kept in step with renames).
  useEffect(() => {
    if (pageWindow && pageTitle !== undefined) setThisWindowTitle(pageTitle.trim() || i18n.t("common.untitled"));
  }, [pageWindow, pageTitle]);

  // Drop tabs for pages that were deleted; keep open panes' page records (mode, background) fresh.
  useEffect(() => {
    const sync = (s: ReturnType<typeof useNotebookStore.getState>) => {
      if (!s.loaded) return;
      useTabsStore.getState().prune(new Set(s.tree.pages.map((p) => p.id)));
      for (const i of [0, 1] as const) {
        const ed = editorForPane(i).getState();
        const fresh = s.tree.pages.find((p) => p.id === ed.pageId);
        if (fresh) ed.refreshPage(fresh);
      }
    };
    sync(useNotebookStore.getState());
    return useNotebookStore.subscribe(sync);
  }, []);

  useEffect(
    () =>
      bindLiveShortcuts((action, detail) =>
        pageWindow && ignoredInPageWindow(action)
          ? undefined
          : action === "tab.new"
            ? startNewTab(navigate)
            : runEditorShortcut(action, detail),
      ),
    [navigate, pageWindow],
  );
  useEffect(() => watchThumbnails(), []);
  // Code runtimes live as long as their page is open in a tab; leaving the editor ends them all.
  useEffect(() => {
    const unsub = useTabsStore.subscribe((s) => disposeClosedPages(new Set(s.tabs.flatMap((t) => t.panes.map((p) => p.pageId)))));
    return () => {
      unsub();
      disposeAll();
    };
  }, []);
  // One recording replay per pane: following its pages, closed when the pane or the editor goes.
  useEffect(() => watchPaneReplays(), []);
  // Box editors are separate chunks: fetch them once the editor is up, ahead of the first edit.
  useEffect(() => preloadBoxEditors(), []);
  // "This page is full" toast when the pen is refused at the element limit (each pane's store).
  useEffect(() => {
    const unsubs = ([0, 1] as const).map((i) => watchPageLimit(editorForPane(i)));
    return () => unsubs.forEach((u) => u());
  }, []);

  if (!pageId || !tab || !tab.panes.some((p) => p.pageId === pageId)) return null;

  return (
    <div className={pageWindow ? "editor-shell page-window" : "editor-shell"}>
      {!presenting && <TopBar />}
      {!pageWindow && <TabBar />}
      <div className={leftHanded ? "editor-row reverse" : "editor-row"}>
        {!pageWindow && <Sidebar />}
        <div className="editor" data-dock={dock}>
          {!presenting && <Toolbar />}
          <div className="editor-canvas">
          <div className={tab.panes.length === 2 ? "panes split" : "panes"}>
            {tab.panes.map((pane, i) => (
              <div
                key={i}
                className={tab.focusedPaneIndex === i && tab.panes.length === 2 ? "pane focused" : "pane"}
                onPointerDownCapture={() => {
                  if (tab.focusedPaneIndex !== i) useTabsStore.getState().focusPane(tab.id, i as PaneIndex);
                }}
              >
                {/* Rebuilt for each page; it slides as one when the page turns. */}
                <PanePage key={pane.pageId} store={editorForPane(i as PaneIndex)}>
                <CanvasView pageId={pane.pageId} store={editorForPane(i as PaneIndex)} />
                {/* Live tutor (checks only with AI consent and a key); renders nothing. */}
                <TutorController store={editorForPane(i as PaneIndex)} pane={i as PaneIndex} />
                <PaneOverlay store={editorForPane(i as PaneIndex)} />
                <OriginLabels store={editorForPane(i as PaneIndex)} />
                {/* The ruler: above the page's DOM overlays, below the bottom bars. */}
                <RulerLayer store={editorForPane(i as PaneIndex)} />
                <PresentationBar store={editorForPane(i as PaneIndex)} />
                <ReplayBar store={editorForPane(i as PaneIndex)} replay={replayForPane(i as PaneIndex)} />
                <StudyBar store={editorForPane(i as PaneIndex)} run={runForPane(i as PaneIndex)} />
                </PanePage>
                <PageTurnOverlay store={editorForPane(i as PaneIndex)} />
              </div>
            ))}
          </div>
          {!presenting && <SelectionBar />}
          </div>
        </div>
      </div>
      <FrameOrderPanel />
      {settingsPage && (
        <PageSettingsDialog key={settingsPage.id} page={settingsPage} onClose={() => useChromeStore.getState().openPageSettings(null)} />
      )}
    </div>
  );
}
