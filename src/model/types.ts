// Hand-written mirror of crates/mate-core model.rs, storage/notebook.rs and settings.rs.
// Keep field names and enum strings identical to the Rust serde output.

import type { GraphDomain, GraphExpression, GraphKind } from "../graph/data";

export type PageMode = "canvas" | "page";
export type RulerUnits = "both" | "metric" | "imperial";
export type RulerLengthSnap = "off" | "1mm" | "5mm" | "1cm" | "1/8in" | "1/4in";
export type PenStyle = "pen" | "highlighter" | "fountain-pen" | "pencil" | "cover";
export type ElementType =
  | "stroke"
  | "shape"
  | "text"
  | "image"
  | "text-box"
  | "codespace"
  | "graph"
  | "slide"
  | "table"
  | "media"
  | "connector"
  | "frame"
  | "mindmap";
export type BackgroundType =
  | "blank"
  | "ruled"
  | "ruled-no-margin"
  | "grid"
  | "grid-uniform"
  | "dot-grid"
  | "isometric"
  | "hex"
  | "cornell"
  | "handwriting"
  | "columns"
  | "music"
  | "custom";
export type ShapeType =
  | "rectangle"
  | "circle"
  | "ellipse"
  | "triangle"
  | "line"
  | "arrow"
  | "diamond"
  | "pentagon"
  | "hexagon"
  | "star"
  | "polygon";
export type AspectPreset = "a4" | "letter" | "16:9" | "4:3" | "square";
export type EntityKind = "bookshelf" | "unit" | "section" | "page";

export interface Point {
  x: number;
  y: number;
  pressure: number;
  timestamp: number;
  tiltX?: number;
  tiltY?: number;
  width?: number;
}

export interface BackgroundConfig {
  type: BackgroundType;
  spacing: number;
  gridColor?: string;
  ruleInsetX?: number;
  offsetX?: number;
  dotRadius: number;
  customImageUrl?: string;
}

export interface Bookshelf {
  id: string;
  title: string;
  icon?: string;
  color?: string;
  order: number;
  isExpanded: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  version: number;
  /** The folder this one sits in; absent at the Library root. */
  parentId?: string;
}

export interface Unit {
  id: string;
  title: string;
  icon?: string;
  color?: string;
  isFavourite: boolean;
  bookshelfId?: string;
  isExpanded: boolean;
  orderIndex: number;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  version: number;
}

export interface Section {
  id: string;
  unitId: string;
  title: string;
  color: string;
  icon?: string;
  orderIndex: number;
  isExpanded: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  version: number;
}

export interface Page {
  id: string;
  sectionId: string;
  parentId?: string;
  title: string;
  isExpanded: boolean;
  isFavourite: boolean;
  depth: number;
  mode: PageMode;
  backgroundConfig: BackgroundConfig;
  pageWidth?: number;
  pageHeight?: number;
  thumbnailVersion: number;
  icon?: string;
  orderIndex: number;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  version: number;
  /** Provenance of an imported page (`source`, `sourcePageId`, `sourceFingerprint`). */
  importMetadata?: Record<string, unknown>;
}

export interface Element {
  id: string;
  pageId: string;
  type: ElementType;
  points: Point[];
  color: string;
  width: number;
  height?: number;
  isHighlighter: boolean;
  penStyle?: PenStyle;
  imageUrl?: string;
  shapeType?: ShapeType;
  fillColor?: string;
  boxWidth?: number;
  boxHeight?: number;
  content?: unknown;
  classification?: unknown;
  uiGroupId?: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  version: number;
  lastWriteId?: string;
}

export interface NotebookTree {
  bookshelves: Bookshelf[];
  units: Unit[];
  sections: Section[];
  pages: Page[];
}

export interface TrashItem {
  kind: EntityKind;
  id: string;
  title: string;
  deletedAt: string;
}

export type Theme = "light" | "dark" | "sepia" | "high-contrast";

/** A cover is drawn either as a freehand stroke or as a box dragged out. */
export type CoverShape = "stroke" | "box";

/** Toolbar arrangement: rows of item ids (`"sep"` is a separator), plus every id the user has already seen. */
export interface ToolbarLayout {
  rows: string[][];
  known: string[];
}

/** A named toolbar arrangement and the side it sits on. */
export interface InterfacePreset {
  id: string;
  name: string;
  toolbarLayout: ToolbarLayout | null;
  toolbarDock: "top" | "bottom" | "left" | "right";
}

export interface PenPreset {
  id: string;
  type: "pen" | "fountain-pen" | "highlighter" | "cover";
  color: string;
  width: number;
  sharpness?: number;
  /** Cover presets only; absent reads as "stroke". */
  coverShape?: CoverShape;
}

/** A named graph setup for one kind: domain, grid and optionally the expressions (with colours). */
export interface GraphPreset {
  id: string;
  name: string;
  kind: GraphKind;
  domain: GraphDomain;
  grid: boolean;
  /** When present, applying the preset replaces the graph's expressions. */
  expressions?: GraphExpression[];
  /** The preset new graphs of this kind start from (at most one per kind). */
  isDefault: boolean;
}

/** A catalog id from Rust (`ai::catalog`), e.g. "anthropic", "ollama" or "custom". */
export type AiProvider = string;

/** Whether a provider can read handwriting (images). */
export type AiVision = "yes" | "dependsOnModel" | "no";

export type AiProviderGroup = "cloud" | "local" | "custom";
/** What a service costs (Rust `catalog::Cost`); worded by `ai.cost.<code>`. */
export type AiCost = "paid" | "paidLow" | "paidSomeFree" | "freeTier" | "freeLocal" | "depends";
/** Where checked notes go (Rust `catalog::Privacy`); worded by `ai.privacy.<code>` with the label. */
export type AiPrivacy = "sentTo" | "sentToAndMaker" | "textSentTo" | "local" | "custom";

/** One entry of the provider catalog (`list_ai_providers`). */
export interface AiProviderInfo {
  id: AiProvider;
  label: string;
  group: AiProviderGroup;
  needsKey: boolean;
  editableBaseUrl: boolean;
  defaultBaseUrl: string;
  defaultModel: string;
  vision: AiVision;
  canListModels: boolean;
  /** Where to get a key; empty when none. */
  keyUrl: string;
  cost: AiCost;
  privacy: AiPrivacy;
}

/** What the UI may know about the AI setup (the key itself never leaves Rust). */
export interface AiStatus {
  /** A key is stored (cloud), always (local), or an address is set (custom); never with a refused address. */
  configured: boolean;
  /** A non-empty key is stored for the provider. */
  hasKey: boolean;
  /** The effective address is on this computer or the local network (never for cloud services). */
  local: boolean;
  provider: AiProvider;
  model: string;
  consent: boolean;
  needsKey: boolean;
  vision: AiVision;
  /** The address in use (the override, or the provider's default). */
  baseUrl: string;
}

export type VerdictDomain = "arithmetic" | "algebra" | "calculus" | "geometry" | "trigonometry" | "physics" | "other";
export type ErrorNature = "slip" | "procedural" | "conceptual";
export type VerdictCode = "INCOMPLETE" | "OK" | "CONCEPTUAL" | "ARITHMETIC" | "ALGEBRA" | "CALCULUS";
export type VerdictKind = "math" | "diagram";

export type TutorMode = "live" | "onask";

export interface Transcription {
  kind: "text" | "code";
  text: string;
}

/** The tutor's verdict on one stroke group (Rust `ai::verdict::Verdict`). */
export interface Verdict {
  description: string;
  latex: string;
  /** true right, false wrong, null incomplete. */
  correct: boolean | null;
  domain: VerdictDomain;
  errorNature: ErrorNature | null;
  hint: string | null;
  explanation: string | null;
  nextSteps: string | null;
  focusSpan: string | null;
  illegible: boolean;
  transcription: Transcription | null;
  /** Computed in Rust from `correct`/`errorNature`/`domain`; ignored when sent. */
  code: VerdictCode;
  /** Computed in Rust from `latex`; ignored when sent. */
  kind: VerdictKind;
}

export interface GroupBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A persisted verdict for one stroke group (Rust `storage::Recognition`, verdict flattened). */
export interface Recognition extends Verdict {
  pageId: string;
  strokeGroupId: string;
  elementIds: string[];
  bounds: GroupBounds;
  /** When the group's ink was captured for the request (ms since the epoch, `Date.now()`). */
  capturedAt: number;
  source: "auto" | "user";
  /** The user set `correct` by hand ("Mark as correct"). */
  userOverride: boolean;
  provider: string;
  model: string;
  /** Stamped by Rust when empty. */
  createdAt: string;
  /** Always stamped by Rust. */
  updatedAt: string;
}

/** What `upsertRecognition` sends: `code`/`kind` are computed in Rust. */
export type RecognitionInput = Omit<Recognition, "code" | "kind">;

/** `stale`: the ink changed after capture, or a newer capture is stored; nothing was written. */
export type UpsertOutcome = "stored" | "stale";

/** One full-text match. Hits arrive best first. */
export interface SearchHit {
  pageId: string;
  strokeGroupId: string;
  /** Plain text; matched terms are wrapped in `SNIPPET_OPEN`/`SNIPPET_CLOSE` (src/ipc/recognition). */
  snippet: string;
  /** FTS5 bm25 score: lower is a better match. */
  rank: number;
}

export interface LearningEvent {
  /** Generated by Rust when empty or omitted. */
  id?: string;
  pageId: string;
  strokeGroupId?: string | null;
  /** e.g. "attempt", "hint_shown", "why_shown", "next_shown", "override", "ask", "erase", "edit". */
  kind: string;
  payload?: unknown;
  /** Stamped by Rust when empty or omitted. */
  createdAt?: string;
}

/** One finger on a touch screen: "auto" draws unless a stylus was seen in the last 2 s, "draw" always
 * draws, "pan" never draws (two fingers always pan/pinch). */
export type FingerAction = "auto" | "draw" | "pan";

export interface Settings {
  settingsVersion: number;
  theme: Theme;
  handedness: string;
  /** Pane edge the editor toolbar is docked to. */
  toolbarDock: "top" | "bottom" | "left" | "right";
  libraryView: string;
  sidebarLayout: string;
  shortcutHintMode: string;
  dismissedHints: Record<string, boolean>;
  invertImagesInDarkMode: boolean;
  staticSnapshotCache: boolean;
  showZoomIndicator: boolean;
  defaultPageMode: PageMode;
  defaultBackground: BackgroundType;
  /** Line / grid / dot spacing of a new page's background (page units, 10..200). */
  defaultBackgroundSpacing: number;
  alignTextToLines: boolean;
  defaultPageAspectRatio: string;
  defaultPageOrientation: string;
  defaultPenColor: string;
  defaultPenWidth: number;
  defaultHighlighterColor: string;
  defaultHighlighterWidth: number;
  defaultCoverColor: string;
  defaultCoverWidth: number;
  defaultTextColor: string;
  defaultTextSize: number;
  defaultShapeType: ShapeType;
  defaultShapeStrokeColor: string;
  defaultShapeFillColor: string;
  defaultShapeStrokeWidth: number;
  defaultShapeFillOpacity: number;
  /** Connector tool defaults: routing mode, stroke colour, width (page units) and dash. */
  defaultConnectorMode: "straight" | "curve" | "elbow";
  defaultConnectorColor: string;
  defaultConnectorWidth: number;
  defaultConnectorDash: "solid" | "dashed";
  /** Swatch id (yellow, orange, pink, green, blue, purple, grey, white) of a new sticky note. */
  defaultNoteColor: string;
  /** Presentation: paint the desk and paper black outside the current frame. */
  presentBlackBackground: boolean;
  /** Presentation: the frame fills the viewport (cropped) instead of fitting whole. */
  presentFill: boolean;
  defaultEraserType: string;
  defaultEraserWidth: number;
  eraserEraseShapes: boolean;
  eraserEraseImages: boolean;
  inkToShape: boolean;
  inkToShapeSnapsOnRelease: boolean;
  /** Closed shapes made by perfect shapes / ink to shape are filled with a light tint of the ink colour. */
  perfectShapesFill: boolean;
  inkToShapeDwellMs: number;
  /** Offer the line ends popover after a stroke snaps to a line or arrow. */
  lineCapsPopover: boolean;
  scribbleToErase: boolean;
  scribbleEraseSensitivity: string;
  strokeStabilization: number;
  fountainPenNibFlatness: number;
  palmRejection: string;
  snapToGrid: boolean;
  /** Snap a moved or resized selection to other elements' edges and centres. */
  smartGuides: boolean;
  /** Ruler scales: metric on one edge and imperial on the other, or one system on both. */
  rulerUnits: RulerUnits;
  /** Ruler angle snap step in degrees (0 = off). */
  rulerAngleSnap: number;
  rulerLengthSnap: RulerLengthSnap;
  penBarrelButtonAction: string;
  penEraserButtonAction: string;
  scrollBehavior: string;
  /** How touch and the page keys turn pages: "swipe" (sideways) or "scroll" (vertical). */
  pageTurn: string;
  pinchToZoom: boolean;
  /** A finger that pans zooms in (×2) about the spot it double-taps. */
  doubleTapZoom: boolean;
  /** Two quick taps with two fingers undo the last action. */
  twoFingerDoubleTapUndo: boolean;
  /** Page mode: a sheet narrower than the view stays centred horizontally. */
  centerPageHorizontally: boolean;
  /** What one finger does on a touch screen (see `FingerAction`). */
  fingerAction: FingerAction;
  conversionEnabled: boolean;
  correctnessMode: boolean;
  tutorUnderlineErrors: boolean;
  tutorShowChecking: boolean;
  tutorEnabled: boolean;
  /** "live": check each group as it settles; "onask": only groups the user asks about. */
  tutorMode: TutorMode;
  tutorDoubleTapAsk: boolean;
  tutorHoldToAsk: boolean;
  tutorVerdictChangeGate: string;
  aiConsent: boolean | null;
  aiProvider: AiProvider;
  /** Empty means the provider's default model. */
  aiModel: string;
  /** Empty means the provider's default address; only used by local and custom providers. */
  aiBaseUrl: string;
  /** Dictation service (a speech catalog id from Rust). */
  speechProvider: string;
  /** Empty means the speech service's default model. */
  speechModel: string;
  /** Empty means the speech service's default address; only used by local and custom services. */
  speechBaseUrl: string;
  /** Recordings may be sent to the speech service; null until the user is asked. */
  speechConsent: boolean | null;
  /** Dictated maths is written as notation (and a maths box when the engine can read it). */
  dictationMath: boolean;
  /** Dictated text goes to the AI assistant to fix punctuation, casing and spoken maths. */
  dictationTidy: boolean;
  /** Wolfram|Alpha may be sent typed maths when the user asks. */
  wolframConsent: boolean;
  /** Interface language: "system" (follow the OS) or a supported code ("en", "it", …). */
  language: string;
  trashRetentionDays: number;
  defaultExportFormat: string;
  recentColors: string[];
  /** Colours the user saved as swatches in the colour pickers (hex, at most 32). */
  customSwatches: string[];
  toolbarPresets: PenPreset[];
  /** The user's toolbar arrangement; `null` = the built-in default for the platform (see `src/toolbar/layout.ts`). */
  toolbarLayout: ToolbarLayout | null;
  /** Named toolbar arrangements (layout and side); empty until the user saves one. */
  interfacePresets: InterfacePreset[];
  /** Named graph presets, all kinds (filtered per kind where shown). */
  graphPresets: GraphPreset[];
  /** Per-action key overrides; empty means all defaults. */
  keybindings: KeybindingOverride[];
  onboardingDone: boolean;
  lastSeenVersion: string;
  playgroundPageId: string | null;
  penHaptics: boolean;
  checkUpdatesOnStartup: boolean;
}

export interface KeybindingOverride {
  action: string;
  keys: string;
}

/** One answer in a cover study run; stored as a `recall` learning event. */
export interface RecallAnswer {
  pageId: string;
  elementId: string;
  knew: boolean;
  runId: string;
}

export interface RecallRun {
  runId: string;
  /** When the run's last answer was given. */
  at: string;
  known: number;
  total: number;
}

export interface RecallPageStats {
  pageId: string;
  covers: number;
  answers: number;
  known: number;
  runs: number;
  last: RecallRun | null;
  /** Known rate of the last 8 runs, oldest first. */
  trend: number[];
}

export interface RecallRate {
  answers: number;
  known: number;
}

export interface RecallUnitStats {
  pages: RecallPageStats[];
  covers: number;
  all: RecallRate;
  last7: RecallRate;
  last30: RecallRate;
}
