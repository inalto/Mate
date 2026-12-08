//! User settings persisted as `settings.json` (spec: `01-data-model-and-sync.md` section 5).
//!
//! The struct is camelCase on the wire. Every field defaults individually, so partial or older
//! files load and unknown keys are ignored.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// The user's toolbar arrangement: rows of item ids (`"sep"` is a separator),
/// plus every id the user has already been shown.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ToolbarLayout {
    pub rows: Vec<Vec<String>>,
    pub known: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PenPreset {
    pub id: String,
    /// `"pen" | "fountain-pen" | "highlighter" | "cover"`.
    pub r#type: String,
    pub color: String,
    pub width: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sharpness: Option<f64>,
    /// Cover presets only: `"stroke" | "box"`; absent reads as `"stroke"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_shape: Option<String>,
}

/// A named toolbar arrangement and the side it sits on.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InterfacePreset {
    pub id: String,
    pub name: String,
    pub toolbar_layout: Option<ToolbarLayout>,
    /// `"top" | "bottom" | "left" | "right"`.
    pub toolbar_dock: String,
}

fn preset(id: &str, kind: &str, color: &str, width: f64) -> PenPreset {
    PenPreset {
        id: id.into(),
        r#type: kind.into(),
        color: color.into(),
        width,
        sharpness: None,
        cover_shape: None,
    }
}

fn default_toolbar_presets() -> Vec<PenPreset> {
    vec![
        preset("preset-1", "pen", "#000000", 4.11),
        preset("preset-2", "pen", "#C62828", 4.11),
        preset("preset-3", "pen", "#1565C0", 4.11),
        preset("preset-4", "highlighter", "#FDE047", 20.06),
        preset("preset-5", "fountain-pen", "#000000", 4.11),
    ]
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphDomain {
    pub x_min: f64,
    pub x_max: f64,
    pub y_min: f64,
    pub y_max: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphExpression {
    pub id: String,
    pub latex: String,
    pub color: String,
    pub visible: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// A piecewise function (`latex` repeats the first piece's).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pieces: Option<Vec<GraphPiece>>,
    /// The study items drawn on the plot; opaque here (the app validates it when reading).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub study: Option<serde_json::Value>,
}

/// One piece of a piecewise function: `latex` on [min, max) by default (missing bound: unbounded).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphPiece {
    pub latex: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_closed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_closed: Option<bool>,
}

/// A named graph setup for one kind (`"2d-function" | "2d-polar" | "2d-parametric"`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphPreset {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub domain: GraphDomain,
    pub grid: bool,
    /// When present, applying the preset replaces the graph's expressions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expressions: Option<Vec<GraphExpression>>,
    pub is_default: bool,
}

/// A user override of one action's key binding (`keys` is a chord string such as `"Mod+Shift+K"`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeybindingOverride {
    pub action: String,
    pub keys: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub settings_version: u32,
    // Appearance
    /// `"light" | "dark" | "sepia" | "high-contrast"`.
    pub theme: String,
    pub handedness: String,
    /// `"top" | "bottom" | "left" | "right"`.
    pub toolbar_dock: String,
    pub library_view: String,
    pub sidebar_layout: String,
    pub shortcut_hint_mode: String,
    pub dismissed_hints: BTreeMap<String, bool>,
    pub invert_images_in_dark_mode: bool,
    pub static_snapshot_cache: bool,
    pub show_zoom_indicator: bool,
    // New page
    pub default_page_mode: String,
    pub default_background: String,
    pub default_background_spacing: f64,
    pub align_text_to_lines: bool,
    pub default_page_aspect_ratio: String,
    pub default_page_orientation: String,
    // Pen
    pub default_pen_color: String,
    pub default_pen_width: f64,
    pub default_highlighter_color: String,
    pub default_highlighter_width: f64,
    pub default_cover_color: String,
    pub default_cover_width: f64,
    // Text
    pub default_text_color: String,
    pub default_text_size: f64,
    // Shapes
    pub default_shape_type: String,
    pub default_shape_stroke_color: String,
    pub default_shape_fill_color: String,
    pub default_shape_stroke_width: f64,
    pub default_shape_fill_opacity: f64,
    // Connectors
    /// `"straight" | "curve" | "elbow"`.
    pub default_connector_mode: String,
    pub default_connector_color: String,
    pub default_connector_width: f64,
    /// `"solid" | "dashed"`.
    pub default_connector_dash: String,
    /// Swatch id of a new sticky note.
    pub default_note_color: String,
    // Presentation
    pub present_black_background: bool,
    pub present_fill: bool,
    // Eraser
    pub default_eraser_type: String,
    pub default_eraser_width: f64,
    pub eraser_erase_shapes: bool,
    pub eraser_erase_images: bool,
    // Ink
    pub ink_to_shape: bool,
    pub ink_to_shape_snaps_on_release: bool,
    pub perfect_shapes_fill: bool,
    pub ink_to_shape_dwell_ms: u32,
    pub line_caps_popover: bool,
    pub scribble_to_erase: bool,
    pub scribble_erase_sensitivity: String,
    pub stroke_stabilization: f64,
    pub fountain_pen_nib_flatness: f64,
    // Input
    pub palm_rejection: String,
    pub snap_to_grid: bool,
    /// Snap a moved or resized selection to other elements' edges and centres (smart guides).
    pub smart_guides: bool,
    /// Ruler scales: "both" (metric and imperial), "metric" or "imperial".
    pub ruler_units: String,
    /// Ruler angle snap step in degrees (0 = off).
    pub ruler_angle_snap: f64,
    /// Ruler length snap: "off", "1mm", "5mm", "1cm", "1/8in" or "1/4in".
    pub ruler_length_snap: String,
    pub pen_barrel_button_action: String,
    pub pen_eraser_button_action: String,
    pub scroll_behavior: String,
    /// How touch and the page keys turn pages: "swipe" (sideways) or "scroll" (vertical).
    pub page_turn: String,
    pub pinch_to_zoom: bool,
    /// A finger that pans zooms in (×2) about the spot it double-taps.
    pub double_tap_zoom: bool,
    /// Two quick taps with two fingers undo the last action.
    pub two_finger_double_tap_undo: bool,
    /// Page mode: a sheet narrower than the view stays centred horizontally.
    pub center_page_horizontally: bool,
    /// What one finger does on a touch screen: `"auto"` (draws unless a stylus was seen in the
    /// last 2 s), `"draw"` (always draws) or `"pan"` (never draws). Replaces the boolean
    /// `drawWithFinger` (`true` loads as `"draw"`, `false` as `"auto"`).
    pub finger_action: String,
    // Tutor
    pub conversion_enabled: bool,
    pub correctness_mode: bool,
    pub tutor_underline_errors: bool,
    pub tutor_show_checking: bool,
    pub tutor_enabled: bool,
    /// `"live"` (check each group as it settles) or `"onask"` (only groups the user asks about).
    pub tutor_mode: String,
    pub tutor_double_tap_ask: bool,
    pub tutor_hold_to_ask: bool,
    pub tutor_verdict_change_gate: String,
    // Misc
    pub ai_consent: Option<bool>,
    /// A catalog id (`ai::catalog`); unknown ids fall back to `"anthropic"`.
    pub ai_provider: String,
    /// Empty means the provider's default model (`ai::default_model`).
    pub ai_model: String,
    /// Overrides the provider's address (local and custom providers only). Empty = the default.
    pub ai_base_url: String,
    /// Dictation service: a speech catalog id (`ai::speech`); unknown ids fall back to `"openai"`.
    pub speech_provider: String,
    /// Empty means the speech service's default model.
    pub speech_model: String,
    /// Overrides the speech service's address (local and custom only). Empty = the default.
    pub speech_base_url: String,
    /// Recordings may be sent to the speech service. `None` until the user is asked.
    pub speech_consent: Option<bool>,
    /// Dictated maths ("y equals x plus ten") is written as notation (and a maths box when the
    /// maths engine can read it). On by default; works offline.
    pub dictation_math: bool,
    /// Dictated text is sent to the AI assistant to fix punctuation and casing (and to recognise
    /// spoken maths). Needs the assistant's consent; off until the user turns it on.
    pub dictation_tidy: bool,
    /// Wolfram|Alpha may be asked (the typed maths is sent to it). Off until the user turns it on.
    pub wolfram_consent: bool,
    /// Interface language: `"system"` (follow the OS) or a supported code (`"en"`, `"it"`, …).
    pub language: String,
    pub trash_retention_days: u32,
    pub default_export_format: String,
    // Mate additions
    /// Most recent first, max 6 entries.
    pub recent_colors: Vec<String>,
    /// Colours the user saved as swatches in the colour pickers (hex, at most 32).
    pub custom_swatches: Vec<String>,
    pub toolbar_presets: Vec<PenPreset>,
    /// `None` = the built-in default for the platform; see `src/toolbar/layout.ts`.
    pub toolbar_layout: Option<ToolbarLayout>,
    /// Named toolbar arrangements; empty until the user saves one.
    pub interface_presets: Vec<InterfacePreset>,
    /// Named graph presets for every graph kind; empty until the user saves one.
    pub graph_presets: Vec<GraphPreset>,
    // Phase 5
    /// Per-action key binding overrides (empty means all defaults).
    pub keybindings: Vec<KeybindingOverride>,
    pub onboarding_done: bool,
    /// App version whose release notes were last shown; empty before the first run.
    pub last_seen_version: String,
    /// The Playground page created by onboarding, if any.
    pub playground_page_id: Option<String>,
    pub pen_haptics: bool,
    pub check_updates_on_startup: bool,
}

impl Default for Settings {
    fn default() -> Self {
        let s = String::from;
        Self {
            settings_version: 1,
            theme: s("light"),
            handedness: s("right"),
            toolbar_dock: s("top"),
            library_view: s("recent"),
            sidebar_layout: s("split"),
            shortcut_hint_mode: s("always"),
            dismissed_hints: BTreeMap::new(),
            invert_images_in_dark_mode: true,
            static_snapshot_cache: true,
            show_zoom_indicator: false,
            default_page_mode: s("canvas"),
            default_background: s("ruled"),
            default_background_spacing: 40.0,
            align_text_to_lines: true,
            default_page_aspect_ratio: s("a4"),
            default_page_orientation: s("portrait"),
            default_pen_color: s("#000000"),
            default_pen_width: 4.11,
            default_highlighter_color: s("#FDE047"),
            default_highlighter_width: 20.06,
            default_cover_color: s("#334155"),
            default_cover_width: 28.0,
            default_text_color: s("#000000"),
            default_text_size: 21.77,
            default_shape_type: s("rectangle"),
            default_shape_stroke_color: s("#000000"),
            default_shape_fill_color: s("transparent"),
            default_shape_stroke_width: 2.0,
            default_shape_fill_opacity: 1.0,
            default_connector_mode: s("curve"),
            default_connector_color: s("#000000"),
            default_connector_width: 3.0,
            default_connector_dash: s("solid"),
            default_note_color: s("yellow"),
            present_black_background: true,
            present_fill: false,
            default_eraser_type: s("stroke"),
            default_eraser_width: 20.0,
            eraser_erase_shapes: true,
            eraser_erase_images: false,
            ink_to_shape: true,
            ink_to_shape_snaps_on_release: false,
            perfect_shapes_fill: false,
            ink_to_shape_dwell_ms: 750,
            line_caps_popover: true,
            scribble_to_erase: true,
            scribble_erase_sensitivity: s("standard"),
            stroke_stabilization: 35.0,
            fountain_pen_nib_flatness: 35.0,
            palm_rejection: s("high"),
            snap_to_grid: false,
            smart_guides: true,
            ruler_units: s("both"),
            ruler_angle_snap: 15.0,
            ruler_length_snap: s("off"),
            pen_barrel_button_action: s("eraser"),
            pen_eraser_button_action: s("eraser"),
            scroll_behavior: s("pan"),
            page_turn: s("swipe"),
            pinch_to_zoom: true,
            double_tap_zoom: true,
            two_finger_double_tap_undo: true,
            center_page_horizontally: true,
            finger_action: s("auto"),
            conversion_enabled: true,
            correctness_mode: false,
            tutor_underline_errors: true,
            tutor_show_checking: true,
            tutor_enabled: true,
            tutor_mode: s("live"),
            tutor_double_tap_ask: true,
            tutor_hold_to_ask: true,
            tutor_verdict_change_gate: s("enforce"),
            ai_consent: None,
            ai_provider: s("anthropic"),
            ai_model: String::new(),
            ai_base_url: String::new(),
            speech_provider: s("openai"),
            speech_model: String::new(),
            speech_base_url: String::new(),
            speech_consent: None,
            dictation_math: true,
            dictation_tidy: false,
            wolfram_consent: false,
            language: s("system"),
            trash_retention_days: 30,
            default_export_format: s("pdf"),
            recent_colors: Vec::new(),
            custom_swatches: Vec::new(),
            toolbar_presets: default_toolbar_presets(),
            toolbar_layout: None,
            interface_presets: Vec::new(),
            graph_presets: Vec::new(),
            keybindings: Vec::new(),
            onboarding_done: false,
            last_seen_version: String::new(),
            playground_page_id: None,
            pen_haptics: true,
            check_updates_on_startup: true,
        }
    }
}

/// Maps keys from older settings files onto their replacements (the old keys are then unknown,
/// so they are ignored on load and dropped on the next save), and normalises enum-like values the
/// frontend switches on: an unknown `fingerAction` becomes `"auto"`.
fn migrate_legacy_keys(value: &mut serde_json::Value) {
    let serde_json::Value::Object(map) = value else {
        return;
    };
    if let Some(old) = map.remove("drawWithFinger")
        && !map.contains_key("fingerAction")
    {
        let action = if old.as_bool() == Some(true) { "draw" } else { "auto" };
        map.insert("fingerAction".into(), serde_json::Value::String(action.into()));
    }
    if let Some(action) = map.get_mut("fingerAction")
        && !matches!(action.as_str(), Some("auto" | "draw" | "pan"))
    {
        *action = serde_json::Value::String("auto".into());
    }
}

impl Settings {
    /// Parses a settings file. A field with the wrong type falls back to its default instead of
    /// discarding the whole file; only non-JSON or non-object input is an error.
    pub fn from_json_lenient(text: &str) -> Result<Settings, serde_json::Error> {
        let mut value: serde_json::Value = serde_json::from_str(text)?;
        migrate_legacy_keys(&mut value);
        if let Ok(s) = serde_json::from_value::<Settings>(value.clone()) {
            return Ok(s);
        }
        let serde_json::Value::Object(file) = value else {
            return serde_json::from_value(value); // error: not an object
        };
        let defaults = serde_json::to_value(Settings::default())?;
        let serde_json::Value::Object(mut merged) = defaults else {
            return Ok(Settings::default());
        };
        for (key, val) in file {
            let Some(old) = merged.get(&key).cloned() else {
                continue; // unknown key
            };
            merged.insert(key.clone(), val);
            if serde_json::from_value::<Settings>(serde_json::Value::Object(merged.clone()))
                .is_err()
            {
                eprintln!("settings: ignoring wrong-typed value for \"{key}\"; using its default");
                merged.insert(key, old); // wrong type: keep the default
            }
        }
        serde_json::from_value(serde_json::Value::Object(merged))
    }

    /// Reads settings from `path`; a missing or unparsable file yields the defaults.
    pub fn load(path: &Path) -> Settings {
        match fs::read_to_string(path) {
            Ok(text) => Self::from_json_lenient(&text).unwrap_or_else(|e| {
                eprintln!(
                    "settings: could not parse {}: {e}; using defaults",
                    path.display()
                );
                Settings::default()
            }),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Settings::default(),
            Err(e) => {
                eprintln!(
                    "settings: could not read {}: {e}; using defaults",
                    path.display()
                );
                Settings::default()
            }
        }
    }

    /// Atomically writes settings: `<path>.tmp` first, then a rename over the destination.
    pub fn save(&self, path: &Path) -> io::Result<()> {
        let mut tmp = path.as_os_str().to_owned();
        tmp.push(".tmp");
        let tmp = PathBuf::from(tmp);
        let json = serde_json::to_string_pretty(self).map_err(io::Error::other)?;
        fs::write(&tmp, json)?;
        if fs::rename(&tmp, path).is_err() {
            // Windows may refuse to rename over an existing file.
            let _ = fs::remove_file(path);
            fs::rename(&tmp, path)?;
        }
        Ok(())
    }
}
