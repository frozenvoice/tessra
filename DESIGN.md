---
name: Tessra
description: Local-first VS Code API client — a request leaves on its method color and arrives on its result color
colors:
  vscode-fg: "var(--vscode-foreground)"
  vscode-fg-muted: "var(--vscode-descriptionForeground)"
  vscode-bg-editor: "var(--vscode-editor-background)"
  vscode-bg-sidebar: "var(--vscode-sideBar-background)"
  vscode-bg-input: "var(--vscode-input-background)"
  vscode-border: "var(--vscode-panel-border)"
  vscode-focus: "var(--vscode-focusBorder)"
  vscode-button: "var(--vscode-button-background)"
  vscode-button-fg: "var(--vscode-button-foreground)"
  vscode-button-hover: "var(--vscode-button-hoverBackground)"
  vscode-list-active: "var(--vscode-list-activeSelectionBackground)"
  vscode-error: "var(--vscode-errorForeground)"
  vscode-warning: "var(--vscode-editorWarning-foreground)"
  surface-get: "#10539c"
  surface-post: "#8a4a0c"
  surface-put: "#6c3689"
  surface-patch: "#066166"
  surface-delete: "#872465"
  surface-meta: "#445160"
  surface-ws: "#363589"
  surface-get-light: "#0a61b8"
  surface-post-light: "#9e4f0c"
  surface-put-light: "#853cab"
  surface-patch-light: "#046f74"
  surface-delete-light: "#ad2b81"
  surface-meta-light: "#546577"
  surface-ws-light: "#403caa"
  arrival-2xx: "#1e6534"
  arrival-3xx: "#6d5c00"
  arrival-error: "#94221f"
  arrival-2xx-light: "#1f763b"
  arrival-3xx-light: "#7a6600"
  arrival-error-light: "#bd2b28"
  on-surface: "#ffffff"
typography:
  ui:
    fontFamily: "var(--vscode-font-family)"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.35
  editor:
    fontFamily: "var(--vscode-editor-font-family, Consolas, 'Courier New', monospace)"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.4
  label:
    fontFamily: "var(--vscode-font-family)"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "0.02em"
  title:
    fontFamily: "var(--vscode-font-family)"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.3
rounded:
  none: "0"
  xs: "2px"
  sm: "3px"
  md: "4px"
spacing:
  xxs: "2px"
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
  xl: "16px"
components:
  departure-surface:
    backgroundColor: "{colors.surface-get}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.none}"
  arrival-surface:
    backgroundColor: "{colors.arrival-2xx}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.none}"
    height: "44px"
  button-primary:
    backgroundColor: "{colors.on-surface}"
    textColor: "{colors.surface-get}"
    rounded: "{rounded.sm}"
    height: "34px"
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.vscode-fg}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "26px"
  input-field:
    backgroundColor: "transparent"
    textColor: "{colors.vscode-fg}"
    rounded: "{rounded.sm}"
    padding: "0 8px"
    height: "26px"
  request-tab:
    backgroundColor: "transparent"
    textColor: "{colors.vscode-fg-muted}"
    rounded: "{rounded.none}"
    height: "32px"
  request-tab-active:
    backgroundColor: "{colors.surface-get}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.none}"
    height: "32px"
---

# Design System: Tessra

## Overview

**Creative North Star: "노선 (Route Line)"**

A request departs on its method color and arrives on its result color. The active request tab, the status strip and the URL row form one departure surface. The response summary is the arrival surface. A thin rail between them carries both colors and doubles as the split handle. Everything else stays neutral, flat and dense, so the two surfaces answer the two questions that matter: what am I sending, and how did it end.

Tessra is an **Operate** surface inside a VS Code Webview. It is not a marketing dashboard or a SaaS console. Preserve every functional contract (features, messages, keyboard, Body undo/redo, Collection Runner, WebSocket, environments, response viewer) when changing the visual grammar. Claims stay within PRODUCT.md.

**There is one design.** It follows the VS Code light, dark and high contrast themes. Do not add theme presets or alternative skins.

**Key Characteristics:**
- Strongest hierarchy always: Method → URL → Send → Request editing → Response
- Exactly two colored surfaces: departure (method) and arrival (result)
- Neutral, borderless editing area with hairline dividers and compact toolbars
- Request tabs in a vertical list by default, or in a horizontal row
- Tiny tesseract mark beside the environment name as the only brand glyph

## Colors

Neutral surfaces, text and focus come from **VS Code theme tokens**. Tessra owns only the method and result colors, defined in `requestPanelRouteStyles.ts`.

### Departure (method)
`--line` is the surface and `--line-ink` is the readable text color for the same method on a neutral background.

| Method | Dark surface | Light surface |
| --- | --- | --- |
| GET | `#10539c` | `#0a61b8` |
| POST | `#8a4a0c` | `#9e4f0c` |
| PUT | `#6c3689` | `#853cab` |
| PATCH | `#066166` | `#046f74` |
| DELETE | `#872465` | `#ad2b81` |
| HEAD / OPTIONS | `#445160` | `#546577` |
| WebSocket | `#363589` | `#403caa` |

### Arrival (result)
`--arrive` follows the result that is on screen. An SSE stream follows its status code once it completes. A 4xx or 5xx stream shows the error color from the start. A stream that is still open or was stopped keeps the neutral band.

| Result | Dark surface | Light surface |
| --- | --- | --- |
| 2xx, open WebSocket | `#1e6534` | `#1f763b` |
| 3xx | `#6d5c00` | `#7a6600` |
| 4xx, 5xx, failed transport, timed-out stream | `#94221f` | `#bd2b28` |
| Other | meta surface | meta surface |

### Rules
**The Two Surfaces Rule.** Method color fills the departure surface only. Result color fills the arrival surface only. Lists, menus, settings, tables and drawers stay neutral and may use method color as text only.

**The One Success Owner Rule.** Success green belongs to the arrival surface and to test results. Send never turns green.

**The White Action Rule.** Send and Connect are white with `--line` text on the departure surface. Pure white is reserved for that action, Stop in the same place, an active Pin or Compare on the arrival surface, and the field being edited.

**The Host Token Rule.** Prefer VS Code CSS variables over fixed greys. On a colored surface, redefine the host text, hover and focus variables together instead of recoloring each child.

**The Risk Box Rule.** Risk signals such as `TLS insecure` sit in a neutral box on the departure surface so they look the same on every method color.

**Contrast.** Text on both surfaces, muted text included, meets WCAG AA (4.5:1). Many light themes ship a foreground close to that limit, so muted text there is mixed from black instead of a share of the foreground. High contrast themes keep the same surfaces. Dividers and button borders use `--vscode-contrastBorder`, and focus uses the host focus color.

## Typography

**UI Font:** `var(--vscode-font-family)`  
**Editor / Mono Font:** `var(--vscode-editor-font-family)`

One family for chrome and one mono family for URL, bodies, headers and code.

- **Status code** (700, 20px): the arrival surface's first word. The only large text in the panel.
- **Body / UI** (400, 13px): controls, rows, menus. Active tab name uses 600. Method and Send use 700.
- **Editor** (400, 13px mono): bodies, header values, resolved URL. The URL field uses 14px.
- **Secondary** (400, 12px): column headings, tool labels, hints.

**The No Kicker Rule.** Use sentence case labels. No uppercase section labels with wide letter-spacing.

## Layout

1. **Request tabs**: open requests. Vertical list on the left by default, horizontal row on top by choice.
2. **Departure surface**: status strip, then Method · URL · Send. Path Variables sit on the same surface under the URL.
3. **Drawers**: environment and default headers open below the departure surface on a neutral background. Each takes at most 48% of the height (420px). Only the rows scroll, and the title and add buttons stay visible. With both open they shrink so the request editor keeps its space.
4. **Request editor**: Params / Headers / Body / Auth / Scripts / Settings.
5. **Rail**: request/response split with a persisted, user-adjustable ratio.
6. **Arrival surface**: status · time · size · type · resolved URL · timestamps, with Pin, Compare and overflow.
7. **Response tabs, toolbar and body**.

### Request tab layout
- `tessra.requestTabLayout` stores `vertical` (default) or `horizontal`. The button at the end of the tab list changes the same value. It shows its label in the vertical list and only an icon in the horizontal row.
- Below 680px of Webview width, tabs show in a row whatever the saved value is. The saved value does not change.
- The active tab touches the departure surface with no gap or divider in both layouts.
- The active tab and its close button stay visible with any number of tabs. Selecting a tab that is already visible must not move the list.
- Changing the layout never recreates editors. Focus, undo and IME composition survive.

### Width steps
The space left beside the tab list decides the steps, not the window. `syncPanelWidthClasses()` sets `w-max-460`, `576`, `640`, `859`, `900` and `999` on `<html>`, and on the runner overlay for its own width. Hints shrink first, then secondary labels. At `w-max-460` the URL takes the first line and Send the second. Method, URL, Send, response search and the active editor stay usable.

### Edges
VS Code adds 20px side padding to the Webview body. The panel removes it so both surfaces reach the edge. Content aligns to a 12px inset.

**The Primary Path Rule.** Environment, variables, default headers, compare and profile never outrank Method → URL → Send → Request editing → Response.

## Elevation & Depth

Flat. Depth comes from the two surfaces, tonal layering and 1px dividers. Only menus and dialogs use a light shadow for overlap. No glow, hover lift or nested cards.

## Shapes

- **Radius:** 2–4px. Horizontal tabs use 5px on their top corners. No pills or large rounded rectangles.
- **Surfaces:** square edges that run to the panel edge. In the horizontal layout the active tab curves into the surface below it.
- **Dividers:** 1px hairlines mixed from the foreground and background.

## Motion

- Surface color changes take 180ms on `--line` and `--arrive`, registered with `@property` on `body`, which is never recreated.
- While a request is running, a light segment travels along the rail.
- `prefers-reduced-motion` turns both off. No bounce or entrance animation.

## Components

### Request tabs
- Inactive: neutral background, method color as text. Active: departure surface with white text.
- `role="tablist"` reports `aria-orientation`. Arrow keys matching the layout, `Home` and `End` move focus. `Enter` or `Space` opens.
- Pinned tabs come first. "Close tabs to the right" and "Close tabs below" follow the displayed order.

### Status strip
- One quiet row on the departure surface: environment · variables · default headers · history · risk. Details open on demand.
- Weaker than the URL row. No badges or filled chips except the neutral risk box.

### Method + URL row
- Method and URL share one field divided by a hairline. Save, codegen and copy actions stay in the overflow menu.

### Inputs / kv rows
- Borderless cells with hairlines. Editor font for values. Visible focus outline on every control. Tab order follows the order on screen, including open drawers.

### Arrival surface
- Sole owner of success and error emphasis. Pin and Compare stay visible as icons. Mode and metadata live in the overflow menu.
- Transport errors, WebSocket and SSE summaries use the same height and baseline.

### Collection Runner
- Covers the whole panel including the tab list. Its summary row is the arrival surface once the run fails or finishes. Rows use result colors as text.

### Empty / loading / error
- **Empty:** short instruction and one next action. **Loading:** the rail shows progress. Stop replaces Send in place. **Error:** the arrival surface with the message and recovery actions.

## Compatibility

`engines.vscode` is `^1.74.0`. An unsupported selector discards its whole rule.
- Do not use `:has()` or add size-based `@container` rules. The two older status strip rules (480px, 360px) are ignored there. Use the width classes and state classes set by the client script.
- `color-mix()` needs a fallback in the `@supports not (color: color-mix(...))` block. Put the mixed color in a `body` token so the block can replace it.
- Range media queries are not available. Use `min-width` and `max-width`.

## Do's and Don'ts

### Do:
- **Do** keep one departure surface and one arrival surface.
- **Do** check light, dark and both high contrast themes, both tab layouts, and widths from 380px up.
- **Do** keep the request/response split adjustable and persisted.
- **Do** keep header and param rows as the primary edit canvas.

### Don't:
- **Don't** paint a third area with a method or result color.
- **Don't** add theme presets, pill walls, nested cards, glows, bounce or hover lift.
- **Don't** turn Send green after a successful response.
- **Don't** redraw the editor to change the tab layout, colors or width steps.
- **Don't** invent claims beyond PRODUCT.md.
