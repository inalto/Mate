// The editor's selection bar is placed with `left`/`top` from SelectionBar.tsx, which only works
// while `.selection-bar` stays `position: absolute`. A second rule with the same class (the
// Library's bar once had it) silently moved the editor bar off to the left.
import { describe, expect, it } from "vitest";
import baseCss from "../base.css?raw";

/** `position` values declared by rules whose selector list has `.selection-bar` on its own. */
function selectionBarPositions(): string[] {
  const found: string[] = [];
  {
    const css = baseCss.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!selectors.split(",").some((s) => s.trim() === ".selection-bar")) continue;
      const position = /(?:^|;)\s*position\s*:\s*([^;]+)/.exec(body);
      if (position) found.push(position[1].trim());
    }
  }
  return found;
}

describe("selection bar styles", () => {
  it("the_editor_selection_bar_is_only_ever_absolutely_positioned", () => {
    expect(selectionBarPositions()).toEqual(["absolute"]);
  });
});
