// The neighbouring page's picture for a page turn: the size of the view, the page's elements at the
// camera it will open with, and an empty sheet for a page that does not exist yet.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Element, Page } from "../../model/types";

const ipc = vi.hoisted(() => ({ els: [] as Element[] }));
const drawn = vi.hoisted(() => [] as string[]);
vi.mock("../../ipc/elementsQueue", () => ({ elementsQueue: { enqueueUpsert: vi.fn(), enqueueDelete: vi.fn(), flushAll: vi.fn(async () => {}) } }));
vi.mock("../../ipc/elements", () => ({ loadElements: vi.fn(async () => ipc.els) }));
vi.mock("../../ipc/settings", () => ({ getSettings: vi.fn(), patchSettings: vi.fn(async () => {}) }));
vi.mock("../../renderers/registry", async (orig) => {
  const m = await orig<typeof import("../../renderers/registry")>();
  return { ...m, drawElement: (_ctx: unknown, el: Element) => void drawn.push(el.id) };
});

import { DEFAULT_SETTINGS } from "../../model/constants";
import { useSettingsStore } from "../../stores/settings";
import { el } from "../../tools/__tests__/fixtures";
import { blankPreview, renderPagePreview } from "../pagePreview";

const page = { id: "pg", sectionId: "s", title: "t", mode: "page", backgroundConfig: { type: "blank" }, orderIndex: 0, depth: 0 } as unknown as Page;
const vp = { width: 800, height: 600 };

function fakeCtx() {
  const state: Record<string | symbol, unknown> = { globalAlpha: 1 };
  const noop = () => ({ addColorStop() {} });
  return new Proxy(state, {
    get: (t, k) => (k in t ? t[k] : k === "measureText" ? (s: string) => ({ width: String(s).length * 7 }) : noop),
    set: (t, k, v) => {
      t[k] = v;
      return true;
    },
  });
}

beforeEach(() => {
  drawn.length = 0;
  useSettingsStore.setState({ settings: DEFAULT_SETTINGS });
  HTMLCanvasElement.prototype.getContext = (() => fakeCtx()) as unknown as HTMLCanvasElement["getContext"];
});

describe("renderPagePreview", () => {
  it("preview_has_the_viewport_size", async () => {
    ipc.els = [];
    const c = await renderPagePreview(page, vp, 1, "top", "light");
    const dpr = window.devicePixelRatio || 1;
    expect([c.width, c.height]).toEqual([800 * dpr, 600 * dpr]);
  });

  it("preview_paints_the_pages_elements_in_view", async () => {
    // One stroke on the first sheet, one far down on a later sheet.
    ipc.els = [el("top", [[100, 100], [300, 200]], { width: 4 }), el("far", [[100, 3000], [300, 3100]], { width: 4 })];
    await renderPagePreview(page, vp, 1, "top", "light");
    expect(drawn).toEqual(["top"]);
  });

  it("bottom_anchor_paints_the_end_of_the_sheets", async () => {
    ipc.els = [el("top", [[100, 100], [300, 200]], { width: 4 }), el("far", [[100, 3000], [300, 3100]], { width: 4 })];
    await renderPagePreview(page, vp, 1, "bottom", "light");
    expect(drawn).not.toContain("top");
  });

  it("deleted_elements_are_left_out", async () => {
    ipc.els = [{ ...el("gone", [[100, 100], [300, 200]], { width: 4 }), deletedAt: "2026-01-01" }];
    await renderPagePreview(page, vp, 1, "top", "light");
    expect(drawn).toEqual([]);
  });
});

describe("blankPreview", () => {
  it("blank_preview_paints_no_elements", () => {
    const c = blankPreview(page, vp, 1.5, "light");
    expect(c.width).toBeGreaterThan(0);
    expect(drawn).toEqual([]);
  });
});
