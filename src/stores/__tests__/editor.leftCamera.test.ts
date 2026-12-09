// A page opens where it was left: switching books (tabs) and coming back keeps the scroll and zoom.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { el } from "../../tools/__tests__/fixtures";

const queue = vi.hoisted(() => ({ enqueueUpsert: vi.fn(), enqueueDelete: vi.fn(), flushAll: vi.fn(async () => {}), pending: () => 0, failed: () => 0 }));
vi.mock("../../ipc/elementsQueue", () => ({ elementsQueue: queue }));
vi.mock("../../ipc/elements", () => ({ loadElements: vi.fn(async () => [el("ink", [[0, 0], [400, 3000]])]) }));
vi.mock("../../ipc/settings", () => ({ getSettings: vi.fn(), patchSettings: vi.fn(async () => {}) }));

import { createEditorStore, forgetLeftCameras, type EditorStore } from "../editor";
import { useNotebookStore } from "../notebook";

let store: EditorStore;
const s = () => store.getState();

beforeEach(() => {
  forgetLeftCameras();
  store = createEditorStore();
  useNotebookStore.setState({ loaded: true });
  s().setViewport({ width: 800, height: 600 });
});

describe("the place a page was left", () => {
  it("comes back after another page was shown", async () => {
    await s().loadPage("a");
    const opened = s().camera;
    const left = { x: opened.x - 120, y: opened.y - 900, z: opened.z * 1.5 };
    s().setCamera(left);
    await s().loadPage("b");
    expect(s().camera).toEqual(opened);
    await s().loadPage("a");
    expect(s().camera).toEqual(left);
  });

  it("is shared by the two editors of a split view", async () => {
    await s().loadPage("a");
    const left = { ...s().camera, y: s().camera.y - 500 };
    s().setCamera(left);
    await s().loadPage("b");
    const other = createEditorStore();
    other.getState().setViewport({ width: 800, height: 600 });
    await other.getState().loadPage("a");
    expect(other.getState().camera).toEqual(left);
  });

  it("gives way to a page turn, which carries its zoom", async () => {
    await s().loadPage("a");
    s().setCamera({ ...s().camera, y: s().camera.y - 700 });
    await s().loadPage("b");
    s().carryZoom("a", 2);
    await s().loadPage("a");
    expect(s().camera.z).toBe(2);
    expect(s().camera.y).not.toBe(-700);
  });

  it("a page never left opens as usual", async () => {
    await s().loadPage("a");
    const opened = s().camera;
    forgetLeftCameras();
    const fresh = createEditorStore();
    fresh.getState().setViewport({ width: 800, height: 600 });
    await fresh.getState().loadPage("a");
    expect(fresh.getState().camera).toEqual(opened);
  });
});
