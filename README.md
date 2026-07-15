# Yamin — RTL-first text editor

A custom text editor for the browser with first-class right-to-left and
bidirectional text. Built from scratch — no Monaco, no CodeMirror, no
contenteditable. The text buffer, caret, selection, and diff rendering are all
custom.

## Status

v1 scaffold. Working:

- Piece-table buffer as the single source of truth
- DOM-span rendering (browser bidi engine via `unicode-bidi: plaintext` per line)
- Caret and selection drawn as overlays, positioned via native `Range.getClientRects`
  — bidi-correct because it asks the same engine that laid out the text
- Logical arrow-key movement (Left = earlier offset, Right = later offset), Home/End,
  vertical navigation preserving column
- Mouse click + drag selection using `caretPositionFromPoint`
- IME composition via hidden `<textarea>`
- Clipboard copy/cut/paste preserving logical order
- Undo/redo with time-based coalescing
- Line-level + intra-line character diff, with proper RTL rendering
- Base direction: `auto` (per-line, from first strong character — UAX #9 P2/P3),
  `ltr`, or `rtl`

Not yet: soft-wrap, syntax highlighting, LSP, multi-cursor, minimap.

## Run

```bash
npm install
npm run dev
```

Open the printed URL. The demo shows an editable pane and a read-only diff pane.

## Architecture

- [src/buffer.ts](src/buffer.ts) — piece table
- [src/bidi.ts](src/bidi.ts) — character direction + UAX #9 P2/P3
- [src/selection.ts](src/selection.ts) — logical selection model
- [src/history.ts](src/history.ts) — coalescing undo/redo
- [src/diff.ts](src/diff.ts) — line + intra-line LCS diff
- [src/editor.ts](src/editor.ts) — rendering, input, geometry

## Why DOM spans (not canvas)

Correct Arabic shaping and full bidi resolution are only reliably available
through the browser's DOM text engine. Canvas would require re-implementing
UAX #9 and shaping, which is out of scope for v1 and where existing editors
that went the canvas route (including Monaco) have historically struggled.
