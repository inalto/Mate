// Named toolbar arrangements (pure): capture the layout and the side the bar sits on, apply them,
// and keep the list. Stored in settings.interfacePresets. Nothing says which preset is active:
// it is found by comparing, so it can never go stale.
import type { InterfacePreset, Settings, ToolbarLayout } from "../model/types";

type Current = Pick<Settings, "toolbarLayout" | "toolbarDock">;
type Dock = Settings["toolbarDock"];

/** Enough for one arrangement per kind of work, and a list that stays easy to scan. */
export const MAX_PRESETS = 20;
export const MAX_NAME_LENGTH = 40;

const cleanName = (name: string): string => name.trim().slice(0, MAX_NAME_LENGTH).trim();
const sameName = (a: string, b: string): boolean => a.toLocaleLowerCase() === b.toLocaleLowerCase();

const copyLayout = (layout: ToolbarLayout | null): ToolbarLayout | null =>
  layout && { rows: layout.rows.map((row) => [...row]), known: [...layout.known] };

/** A new preset holding the toolbar as it is now, or null when the name is empty. */
export function presetFromCurrent(name: string, settings: Current): InterfacePreset | null {
  const n = cleanName(name);
  if (!n) return null;
  return { id: crypto.randomUUID(), name: n, toolbarLayout: copyLayout(settings.toolbarLayout), toolbarDock: settings.toolbarDock };
}

/**
 * The settings patch that puts the preset on the toolbar. Phones have no left or right dock, so a
 * preset saved on a larger screen keeps the dock the phone has now.
 */
export function applyPreset(preset: InterfacePreset, phone?: { currentDock: Dock }): Partial<Settings> {
  const sideDock = preset.toolbarDock === "left" || preset.toolbarDock === "right";
  return {
    toolbarLayout: copyLayout(preset.toolbarLayout),
    toolbarDock: phone && sideDock ? phone.currentDock : preset.toolbarDock,
  };
}

const sameRows = (a: string[][], b: string[][]): boolean =>
  a.length === b.length && a.every((row, i) => row.length === b[i].length && row.every((slot, j) => slot === b[i][j]));

// `known` only records what the user has seen, so it does not make two arrangements differ.
// The default (null) is one arrangement of its own and equals nothing else.
const sameLayout = (a: ToolbarLayout | null, b: ToolbarLayout | null): boolean =>
  a === null || b === null ? a === b : sameRows(a.rows, b.rows);

/** The id of the first preset that matches the toolbar now, or null. */
export function activePresetId(presets: InterfacePreset[], settings: Current): string | null {
  const hit = presets.find((p) => p.toolbarDock === settings.toolbarDock && sameLayout(p.toolbarLayout, settings.toolbarLayout));
  return hit ? hit.id : null;
}

/** Adds the preset; one with the same name (any case) is overwritten in place, keeping its id. A full list refuses a new name. */
export function savePreset(presets: InterfacePreset[], preset: InterfacePreset): InterfacePreset[] {
  const at = presets.findIndex((p) => sameName(p.name, preset.name));
  if (at >= 0) return presets.map((p, i) => (i === at ? { ...preset, id: p.id } : p));
  return presets.length >= MAX_PRESETS ? presets : [...presets, preset];
}

/** Renames; an empty name, or the name of another preset, changes nothing. */
export function renamePreset(presets: InterfacePreset[], id: string, name: string): InterfacePreset[] {
  const n = cleanName(name);
  if (!n || presets.some((p) => p.id !== id && sameName(p.name, n))) return presets;
  return presets.map((p) => (p.id === id ? { ...p, name: n } : p));
}

export const deletePreset = (presets: InterfacePreset[], id: string): InterfacePreset[] => presets.filter((p) => p.id !== id);

/** Overwrites the preset's arrangement with the one on the toolbar now; the name stays. */
export const updatePreset = (presets: InterfacePreset[], id: string, settings: Current): InterfacePreset[] =>
  presets.map((p) => (p.id === id ? { ...p, toolbarLayout: copyLayout(settings.toolbarLayout), toolbarDock: settings.toolbarDock } : p));
