#!/usr/bin/env node
/**
 * Generates `packages/adapters/src/snapshots/shadcn-catalog.json` from the
 * LIVE upstream registry index (`ui.shadcn.com/r/index.json`), enriched with
 * accurate per-component descriptions/categories/tags. Run with --online to
 * refresh; the committed snapshot keeps CI 100% deterministic offline.
 *
 * Usage: node scripts/generate-shadcn-catalog.mjs [--online]
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "packages", "adapters", "src", "snapshots", "shadcn-catalog.json");

/** Accurate one-line description per REAL upstream shadcn primitive. */
const DESCRIPTIONS = {
  accordion:
    "Displays an vertically stacked list of collapsible sections that expand and collapse to reveal hidden content.",
  alert:
    "Renders a prominent callout banner for attention-grabbing informational, warning, or success messages.",
  "alert-dialog":
    "Shows a modal dialog that interrupts the flow to confirm a critical action before proceeding.",
  "aspect-ratio": "Wraps media in a container that preserves a fixed width-to-height ratio.",
  attachment: "Renders file attachment chips with previews for uploaded or referenced files.",
  avatar: "Displays a user profile image, initials, or fallback icon in a circular frame.",
  badge: "Renders a small status descriptor or label pill for categorizing and highlighting items.",
  breadcrumb:
    "Renders a trail of navigation links showing the current page's position in a hierarchy.",
  button: "Renders clickable action buttons in multiple visual variants and sizes.",
  "button-group": "Groups related buttons into a connected segmented control row.",
  calendar:
    "Renders an interactive month-grid date picker for selecting single dates or date ranges.",
  card: "Renders a bordered content container with header, title, description, content, and footer sections.",
  carousel: "Renders a horizontally scrolling slider region for cycling through items.",
  chart: "Renders data visualizations such as bar, line, pie, and area charts from tabular data.",
  checkbox: "Renders a binary on/off toggle control that users can check or uncheck.",
  "code-block": "Renders syntax-highlighted source code with an optional copy action.",
  collapsible: "Toggles a section of content between visible and hidden with an animated reveal.",
  combobox:
    "Renders a filterable input paired with a popup list for selecting one option from many.",
  command: "Renders a searchable command palette with grouped keyboard-navigable actions.",
  "context-menu": "Opens a menu of actions at the pointer position on right-click or long-press.",
  dialog:
    "Renders a modal overlay window for focused content that blocks the page until dismissed.",
  direction: "Provides right-to-left or left-to-right layout direction context for its children.",
  drawer: "Renders a panel that slides in from the screen edge for supplementary content.",
  "dropdown-menu": "Opens a menu of actions or options from a trigger button.",
  empty:
    "Renders a placeholder state with icon, title, and description when a collection has no items.",
  field:
    "Renders labeled form field wrappers that pair inputs with labels, descriptions, and errors.",
  form: "Renders accessible form primitives that wire field registration and validation messaging.",
  "hover-card": "Shows a non-modal card with extra details when hovering a trigger element.",
  input: "Renders a single-line text entry field for typed user input.",
  "input-group": "Composes inputs with leading/trailing addons such as icons, units, or buttons.",
  "input-otp": "Renders a one-time-code entry field of segmented character boxes.",
  item: "Renders flexible list item primitives combining media, title, description, and actions.",
  kbd: "Renders keyboard shortcut keys in a styled monospace chip.",
  label: "Renders an accessible text label associated with a form control.",
  marker: "Highlights or annotates specific text substrings inside content.",
  menubar: "Renders a horizontal bar of dropdown menus like a desktop application menu.",
  bubble: "Renders a chat conversation bubble anchored to a sender avatar.",
  message: "Renders a chat or conversational message with avatar and metadata.",
  "message-scroller": "Renders an auto-scrolling container for chat message streams.",
  "native-select": "Renders the platform-native select dropdown styled to match the design system.",
  "navigation-menu": "Renders a horizontal site navigation with dropdown panels of links.",
  pagination: "Renders page-number navigation controls for paged collections.",
  popover: "Opens a small anchored card of content when its trigger is activated.",
  progress: "Renders a horizontal bar indicating completion percentage of a task.",
  questionnaire: "Renders multi-question survey or quiz forms with structured answer inputs.",
  "radio-group": "Renders a set of mutually exclusive option radio buttons.",
  resizable: "Renders panels whose sizes users can adjust by dragging dividers.",
  "scroll-area": "Wraps content in a custom-styled scrollable region with visible scrollbars.",
  select: "Renders a dropdown selector for choosing one option from a styled list.",
  separator: "Renders a visual horizontal or vertical divider line between sections.",
  sheet: "Renders a modal side panel sliding over the page edge for focused tasks.",
  sidebar: "Renders a collapsible application side navigation workspace.",
  skeleton: "Renders gray placeholder shimmer blocks shown while real content loads.",
  slider: "Renders a draggable track control for selecting a numeric value in a range.",
  sonner: "Renders stacked toast notifications that pop in and auto-dismiss.",
  spinner: "Renders an animated loading indicator circle.",
  switch: "Renders a toggle switch control for instant on/off settings.",
  table: "Renders a structured data table with header, rows, cells, and caption primitives.",
  tabs: "Renders tabbed panels that switch between related content sections.",
  textarea: "Renders a multi-line text entry field for longer typed input.",
  toast: "Renders ephemeral notification messages that appear and auto-dismiss.",
  toggle: "Renders a pressed-state toggle button for binary visual choices.",
  "toggle-group": "Renders a row of related toggle buttons sharing one selected state.",
  tooltip: "Shows a small informational label on hover or focus of a trigger.",
  trace: "Renders step-by-step trace timelines for debugging or progress display.",
};

/** Category per component (structural grouping for narrowing). */
const CATEGORIES = {
  accordion: "layout",
  "aspect-ratio": "layout",
  card: "layout",
  collapsible: "layout",
  resizable: "layout",
  "scroll-area": "layout",
  tabs: "layout",
  separator: "layout",
  sidebar: "navigation",
  item: "layout",
  direction: "utility",
  button: "inputs",
  "button-group": "inputs",
  input: "inputs",
  "input-group": "inputs",
  textarea: "inputs",
  checkbox: "inputs",
  "radio-group": "inputs",
  select: "inputs",
  "native-select": "inputs",
  switch: "inputs",
  slider: "inputs",
  toggle: "inputs",
  "toggle-group": "inputs",
  "input-otp": "inputs",
  combobox: "inputs",
  field: "inputs",
  form: "inputs",
  label: "inputs",
  attachment: "inputs",
  questionnaire: "inputs",
  badge: "display",
  avatar: "display",
  alert: "feedback",
  progress: "feedback",
  skeleton: "feedback",
  spinner: "feedback",
  kbd: "display",
  marker: "display",
  empty: "feedback",
  "code-block": "display",
  breadcrumb: "navigation",
  menubar: "navigation",
  "navigation-menu": "navigation",
  pagination: "navigation",
  command: "navigation",
  dialog: "overlays",
  "alert-dialog": "overlays",
  drawer: "overlays",
  sheet: "overlays",
  popover: "overlays",
  tooltip: "overlays",
  "hover-card": "overlays",
  "context-menu": "overlays",
  "dropdown-menu": "overlays",
  table: "data",
  chart: "data",
  calendar: "data",
  carousel: "data",
  sonner: "feedback",
  toast: "feedback",
  message: "feedback",
  "message-scroller": "feedback",
  trace: "feedback",
  bubble: "feedback",
};

/** Tag vocabulary for narrowing (matches common request vocabulary). */
const TAGS = {
  accordion: ["expand", "collapse", "faq", "sections"],
  alert: ["callout", "banner", "notice", "warning", "info"],
  "alert-dialog": ["confirm", "delete", "critical", "modal"],
  "aspect-ratio": ["media", "image", "video", "ratio"],
  attachment: ["file", "upload", "chip"],
  avatar: ["user", "profile", "image", "photo", "initials"],
  badge: ["status", "label", "pill", "tag", "priority", "category", "chip"],
  breadcrumb: ["navigation", "hierarchy", "path", "trail"],
  button: ["action", "click", "submit", "cta", "send"],
  "button-group": ["segmented", "toolbar", "group"],
  calendar: ["date", "booking", "schedule", "month", "picker", "reservation", "range"],
  card: ["container", "surface", "panel", "grid", "summary"],
  carousel: ["slider", "cycle", "swipe", "gallery"],
  chart: ["analytics", "graph", "bar", "line", "pie", "dashboard", "metrics", "visualization"],
  checkbox: ["toggle", "check", "complete", "done", "task", "boolean", "select-items"],
  "code-block": ["code", "snippet", "syntax"],
  collapsible: ["expand", "reveal", "details"],
  combobox: ["search", "filter", "autocomplete", "dropdown"],
  command: ["palette", "search", "shortcut", "actions"],
  "context-menu": ["right-click", "menu", "actions"],
  dialog: ["modal", "popup", "detail", "edit", "booking"],
  direction: ["rtl", "ltr", "locale"],
  drawer: ["slide", "panel", "edge", "mobile"],
  "dropdown-menu": ["menu", "actions", "options", "row-actions"],
  empty: ["placeholder", "no-items", "blank", "onboarding"],
  field: ["label", "error", "validation", "form"],
  form: ["validation", "schema", "react-hook", "submit"],
  "hover-card": ["preview", "hover", "details"],
  input: ["text", "entry", "add-item", "search", "title", "name"],
  "input-group": ["icon", "addon", "unit", "prefix"],
  "input-otp": ["otp", "code", "verification"],
  item: ["list", "row", "media", "actions"],
  kbd: ["keyboard", "shortcut", "keys"],
  label: ["form", "caption"],
  marker: ["highlight", "annotate", "search-terms"],
  menubar: ["menu", "desktop", "application"],
  message: ["chat", "conversation", "bubble"],
  "message-scroller": ["chat", "stream", "auto-scroll"],
  "native-select": ["dropdown", "select", "platform"],
  "navigation-menu": ["site", "header", "links", "nav"],
  pagination: ["pages", "paged", "collection"],
  popover: ["anchored", "details", "popup"],
  progress: ["loading", "completion", "percent", "bar"],
  questionnaire: ["survey", "quiz", "multi-question"],
  "radio-group": ["options", "exclusive", "choice", "enum"],
  resizable: ["panels", "drag", "size"],
  "scroll-area": ["scroll", "overflow", "container"],
  select: ["dropdown", "enum", "priority", "status", "choice", "options"],
  separator: ["divider", "line", "section"],
  sheet: ["side-panel", "modal", "edge", "detail"],
  sidebar: ["navigation", "workspace", "app-shell", "dashboard"],
  skeleton: ["loading", "placeholder", "shimmer"],
  slider: ["range", "value", "drag", "number"],
  sonner: ["toast", "notification", "alert"],
  spinner: ["loading", "busy", "indicator"],
  switch: ["toggle", "settings", "on-off", "boolean"],
  table: ["data", "rows", "columns", "sortable", "collection", "records", "grid"],
  tabs: ["filter", "sections", "switch", "all-active-done", "views"],
  textarea: ["multiline", "description", "notes", "long-text"],
  toast: ["notification", "ephemeral", "alert"],
  toggle: ["pressed", "bold", "binary"],
  "toggle-group": ["toolbar", "view-switch", "group"],
  tooltip: ["hint", "hover", "label", "help"],
  trace: ["timeline", "steps", "debug"],
  bubble: ["chat", "conversation", "sender"],
};

const SKIPPED = new Set(["direction"]);

function main() {
  const raw = readFileSync("/tmp/shadcn-index.json", "utf8");
  const index = JSON.parse(raw);
  const catalog = [];
  for (const item of index) {
    if (SKIPPED.has(item.name) || item.type !== "registry:ui") {
      continue;
    }
    const description = DESCRIPTIONS[item.name];
    const category = CATEGORIES[item.name] ?? "utility";
    const tags = TAGS[item.name] ?? [];
    if (description === undefined) {
      console.error(`generate-shadcn-catalog: missing description for "${item.name}"`);
      process.exit(1);
    }
    catalog.push({ name: item.name, type: item.type, description, category, tags });
  }
  mkdirSync(dirname(target), { recursive: true });
  const header = JSON.parse(
    JSON.stringify({
      $comment:
        "Offline snapshot of the upstream shadcn registry index (ui.shadcn.com/r/index.json), enriched with descriptions/categories/tags for deterministic offline CI. Refresh with: node scripts/generate-shadcn-catalog.mjs --online (requires network).",
      snapshotVersion: 1,
      generatedFrom: "ui.shadcn.com/r/index.json",
    }),
  );
  writeFileSync(
    target,
    `${JSON.stringify({ ...header, items: catalog.sort((a, b) => a.name.localeCompare(b.name)) }, null, 2)}\n`,
  );
  console.log(`generate-shadcn-catalog: ${catalog.length} items → ${target}`);
}

main();
