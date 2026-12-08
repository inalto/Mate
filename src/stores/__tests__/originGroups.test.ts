import { describe, expect, it } from "vitest";
import type { Element } from "../../model/types";
import { el } from "../../tools/__tests__/fixtures";
import { originGroups } from "../originGroups";

const sent = (id: string, from: string, at: string, xy: [number, number][], extra: Partial<Element> = {}): Element =>
  el(id, xy, { createdAt: at, content: { origin: { pageId: from, elementId: `orig-${id}` } }, ...extra });
const all = () => true;

describe("originGroups", () => {
  it("one_send_makes_one_group", () => {
    const groups = originGroups(
      [sent("a", "p1", "t1", [[0, 0]]), sent("b", "p1", "t1", [[10, 10]]), sent("c", "p1", "t1", [[20, 20]])],
      all,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].pageId).toBe("p1");
    expect(groups[0].ids).toEqual(["a", "b", "c"]);
    expect(groups[0].elementId).toBe("orig-a");
    expect(groups[0].key).toBe("p1|t1");
  });

  it("two_sends_from_the_same_page_make_two_groups", () => {
    const groups = originGroups([sent("a", "p1", "t2", [[0, 0]]), sent("b", "p1", "t1", [[0, 0]])], all);
    expect(groups.map((g) => g.key)).toEqual(["p1|t1", "p1|t2"]);
  });

  it("deleted_elements_and_elements_without_origin_are_skipped", () => {
    const groups = originGroups(
      [sent("a", "p1", "t1", [[0, 0]], { deletedAt: "x" }), el("plain", [[0, 0]]), sent("b", "p1", "t1", [[0, 0]])],
      all,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].ids).toEqual(["b"]);
  });

  it("a_group_whose_origin_page_is_gone_is_dropped", () => {
    const groups = originGroups([sent("a", "gone", "t1", [[0, 0]]), sent("b", "p1", "t1", [[0, 0]])], (id) => id === "p1");
    expect(groups.map((g) => g.pageId)).toEqual(["p1"]);
  });

  it("bounds_are_the_union_of_the_members", () => {
    const [g] = originGroups([sent("a", "p1", "t1", [[0, 0], [10, 10]]), sent("b", "p1", "t1", [[100, 50], [120, 80]])], all);
    expect(g.bounds.x).toBeLessThanOrEqual(0);
    expect(g.bounds.y).toBeLessThanOrEqual(0);
    expect(g.bounds.x + g.bounds.width).toBeGreaterThanOrEqual(120);
    expect(g.bounds.y + g.bounds.height).toBeGreaterThanOrEqual(80);
    // Stroke width pads the bounds only a little.
    expect(g.bounds.width).toBeLessThan(130);
  });
});
