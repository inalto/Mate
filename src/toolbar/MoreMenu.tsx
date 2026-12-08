// Last button of the bar: the tools hidden from it, how to change what the bar shows, and where it sits.
import { DotsThree } from "@phosphor-icons/react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import DockPopover, { useDock, type Dock } from "../components/DockPopover";
import { useDismiss } from "../components/useDismiss";
import type { Settings } from "../model/types";
import { isMobile } from "../platform";
import { useSettingsStore } from "../stores/settings";
import { activePresetId, applyPreset, MAX_NAME_LENGTH, MAX_PRESETS, presetFromCurrent, savePreset } from "./interfacePresets";
import { ITEMS } from "./items";
import { resolveLayout } from "./layout";

const DOCKS: Dock[] = ["top", "bottom", "left", "right"];

// The saved toolbar arrangements: choosing one applies it, and Save as preset asks for a name.
// It lives inside the popover, so the name field is gone whenever the menu closes.
function PresetsGroup({ close }: { close(): void }) {
  const { t } = useTranslation();
  const settings = useSettingsStore((s) => s.settings);
  const presets = settings.interfacePresets ?? [];
  const active = activePresetId(presets, settings);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const persist = (patch: Partial<Settings>) =>
    useSettingsStore
      .getState()
      .update(patch)
      .catch((err) => console.error("saving toolbar preset failed", err));
  const save = () => {
    const preset = presetFromCurrent(name, settings);
    if (!preset) return;
    close();
    persist({ interfacePresets: savePreset(presets, preset) });
  };
  // A full list still takes a name that is already there: that overwrites it.
  const full = presets.length >= MAX_PRESETS && !presets.some((p) => p.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase());
  return (
    <div role="menu" aria-label={t("toolbar.presets.label")}>
      {presets.length === 0 && <p className="muted tb-menu-note">{t("toolbar.presets.empty")}</p>}
      {presets.map((p) => (
        <button
          key={p.id}
          type="button"
          role="menuitemradio"
          aria-checked={active === p.id}
          className={active === p.id ? "tb-menu-item active" : "tb-menu-item"}
          onClick={() => {
            close();
            persist(applyPreset(p, isMobile() ? { currentDock: settings.toolbarDock } : undefined));
          }}
        >
          {p.name}
        </button>
      ))}
      {naming ? (
        <div className="tb-menu-name">
          <input
            autoFocus
            aria-label={t("toolbar.presets.name")}
            placeholder={t("toolbar.presets.name")}
            maxLength={MAX_NAME_LENGTH}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                save();
              }
            }}
          />
          <button type="button" className="btn" disabled={!name.trim() || full} onClick={save}>
            {t("toolbar.presets.save")}
          </button>
        </div>
      ) : (
        <button type="button" role="menuitem" className="tb-menu-item" onClick={() => setNaming(true)}>
          {t("toolbar.presets.saveAs")}
        </button>
      )}
    </div>
  );
}

export default function MoreMenu({ onCustomize }: { onCustomize(): void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const dock = useDock();
  const saved = useSettingsStore((s) => s.settings.toolbarLayout);
  const { hidden } = resolveLayout(saved, isMobile());
  useDismiss(ref, open, () => setOpen(false));
  const options = isMobile() ? DOCKS.filter((d) => d === "top" || d === "bottom") : DOCKS;
  return (
    <div ref={ref} className="tb-anchor">
      <button
        type="button"
        className="tb-btn"
        data-toolbar-more=""
        aria-label={t("toolbar.more")}
        title={t("toolbar.more")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <DotsThree size={18} weight="bold" />
      </button>
      {open && (
        <DockPopover anchorRef={ref}>
          <div className="tb-popover tb-menu">
            {hidden.length > 0 && (
              <div className="tb-tray" role="group" aria-label={t("toolbar.hiddenTools")}>
                {hidden.map((id) => {
                  const { Button } = ITEMS[id];
                  return <Button key={id} />;
                })}
              </div>
            )}
            <div role="menu" aria-label={t("toolbar.more")}>
              <button
                type="button"
                role="menuitem"
                className="tb-menu-item"
                onClick={() => {
                  setOpen(false);
                  onCustomize();
                }}
              >
                {t("toolbar.customize")}
              </button>
            </div>
            <PresetsGroup close={() => setOpen(false)} />
            <div role="menu" aria-label={t("dock.position")}>
              {options.map((d) => (
                <button
                  key={d}
                  type="button"
                  role="menuitemradio"
                  aria-checked={dock === d}
                  className={dock === d ? "tb-menu-item active" : "tb-menu-item"}
                  onClick={() => {
                    setOpen(false);
                    useSettingsStore
                      .getState()
                      .update({ toolbarDock: d })
                      .catch((err) => console.error("saving toolbar position failed", err));
                  }}
                >
                  {t(`dock.${d}`)}
                </button>
              ))}
            </div>
          </div>
        </DockPopover>
      )}
    </div>
  );
}
