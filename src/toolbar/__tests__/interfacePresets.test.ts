import { describe, expect, it } from "vitest";
import type { InterfacePreset, ToolbarLayout } from "../../model/types";
import {
  activePresetId,
  applyPreset,
  deletePreset,
  MAX_PRESETS,
  presetFromCurrent,
  renamePreset,
  savePreset,
  updatePreset,
} from "../interfacePresets";

const layout = (rows: string[][], known: string[] = ["pens"]): ToolbarLayout => ({ rows, known });
const maths = { toolbarLayout: layout([["pens", "graph"]]), toolbarDock: "left" as const };
const preset = (name: string, s: { toolbarLayout: ToolbarLayout | null; toolbarDock: InterfacePreset["toolbarDock"] }): InterfacePreset =>
  presetFromCurrent(name, s)!;

describe("interfacePresets", () => {
  it("saving_captures_layout_and_dock", () => {
    const p = preset("  Maths ", maths);
    expect(p.name).toBe("Maths");
    expect(p.toolbarLayout).toEqual(maths.toolbarLayout);
    expect(p.toolbarDock).toBe("left");
    expect(p.id).toBeTruthy();
    // A copy: editing the toolbar later does not change the preset.
    maths.toolbarLayout.rows[0].push("ruler");
    expect(p.toolbarLayout!.rows[0]).toEqual(["pens", "graph"]);
    maths.toolbarLayout.rows[0].pop();
  });

  it("applying_gives_back_layout_and_dock", () => {
    const p = preset("Maths", maths);
    expect(applyPreset(p)).toEqual({ toolbarLayout: maths.toolbarLayout, toolbarDock: "left" });
    // On a phone a side dock does not exist: the dock stays, the layout still applies.
    expect(applyPreset(p, { currentDock: "bottom" })).toEqual({ toolbarLayout: maths.toolbarLayout, toolbarDock: "bottom" });
    const top = preset("Text", { toolbarLayout: null, toolbarDock: "top" });
    expect(applyPreset(top, { currentDock: "bottom" })).toEqual({ toolbarLayout: null, toolbarDock: "top" });
  });

  it("active_preset_is_found_by_comparison_and_ignores_known", () => {
    const a = preset("A", maths);
    const b = preset("B", { toolbarLayout: layout([["pens"]]), toolbarDock: "left" });
    const list = [b, a];
    expect(activePresetId(list, { toolbarLayout: layout([["pens", "graph"]], ["pens", "graph", "ruler"]), toolbarDock: "left" })).toBe(a.id);
    expect(activePresetId(list, { toolbarLayout: layout([["pens", "graph"]]), toolbarDock: "top" })).toBeNull();
    expect(activePresetId(list, { toolbarLayout: layout([["graph", "pens"]]), toolbarDock: "left" })).toBeNull();
    // The first of two equal presets wins.
    const twin = { ...a, id: "twin", name: "Twin" };
    expect(activePresetId([twin, a], maths)).toBe("twin");
  });

  it("a_default_layout_preset_matches_only_the_default", () => {
    const def = preset("Default", { toolbarLayout: null, toolbarDock: "top" });
    expect(activePresetId([def], { toolbarLayout: null, toolbarDock: "top" })).toBe(def.id);
    expect(activePresetId([def], { toolbarLayout: layout([["pens"]]), toolbarDock: "top" })).toBeNull();
    const custom = preset("Custom", { toolbarLayout: layout([["pens"]]), toolbarDock: "top" });
    expect(activePresetId([custom], { toolbarLayout: null, toolbarDock: "top" })).toBeNull();
  });

  it("saving_an_existing_name_overwrites_it", () => {
    const first = preset("Maths", maths);
    const again = preset("maths", { toolbarLayout: layout([["pens"]]), toolbarDock: "bottom" });
    const list = savePreset([first], again);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: first.id, name: "maths", toolbarDock: "bottom" });
    expect(list[0].toolbarLayout!.rows).toEqual([["pens"]]);
    // A new name is added, up to the limit.
    expect(savePreset(list, preset("Music", maths))).toHaveLength(2);
    const full = Array.from({ length: MAX_PRESETS }, (_, i) => preset(`P${i}`, maths));
    expect(savePreset(full, preset("One more", maths))).toBe(full);
    expect(savePreset(full, preset("p0", maths))).toHaveLength(MAX_PRESETS);
  });

  it("empty_names_are_refused", () => {
    expect(presetFromCurrent("", maths)).toBeNull();
    expect(presetFromCurrent("   ", maths)).toBeNull();
    const p = preset("Maths", maths);
    expect(renamePreset([p], p.id, "  ")).toEqual([p]);
  });

  it("rename_update_and_delete", () => {
    const a = preset("Maths", maths);
    const b = preset("Music", maths);
    expect(renamePreset([a, b], a.id, " Algebra ").map((p) => p.name)).toEqual(["Algebra", "Music"]);
    // The name of another preset is taken.
    expect(renamePreset([a, b], a.id, "music").map((p) => p.name)).toEqual(["Maths", "Music"]);
    const updated = updatePreset([a, b], b.id, { toolbarLayout: null, toolbarDock: "bottom" });
    expect(updated[1]).toMatchObject({ id: b.id, name: "Music", toolbarLayout: null, toolbarDock: "bottom" });
    expect(updated[0]).toBe(a);
    expect(deletePreset([a, b], a.id)).toEqual([b]);
  });
});
