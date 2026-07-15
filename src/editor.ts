// Editor — glues buffer, selection, history, and DOM rendering together.
//
// Rendering approach: each logical line is one <div class="yamin-line"> with
// unicode-bidi: plaintext. Inside a line, characters are wrapped in a single
// text node normally, or split into styled spans when diff decorations apply.
// The browser resolves bidi runs and shaping (crucial for Arabic).
//
// Caret + selection are drawn as absolutely positioned overlays. We measure
// their pixel geometry from a native DOM Range built over the line's text
// nodes — this gives us bidi-correct visual positions "for free," because we
// are asking the same engine that laid the text out.
//
// Input: a hidden <textarea> off-screen captures keys, paste, and IME events.
// We never let the browser modify its value as document state — after each
// event we read what we need and clear it.

import { PieceTable } from "./buffer.js";
import { History } from "./history.js";
import { collapsed, isCollapsed, normalize, range, type Selection } from "./selection.js";
import { detectBaseDirection } from "./bidi.js";
import { diffLines, type LineChange, type IntraDiff } from "./diff.js";

export interface EditorOptions {
  initialText?: string;
  baseDirection?: "auto" | "ltr" | "rtl";
  readOnly?: boolean;
}

interface LineInfo {
  index: number;
  start: number; // logical offset of first char
  end: number;   // logical offset of newline (exclusive of newline), or buffer end
  text: string;
}

export class Editor {
  private root: HTMLElement;
  private content!: HTMLDivElement;
  private input!: HTMLTextAreaElement;
  private buffer: PieceTable;
  private history = new History();
  private sel: Selection = collapsed(0);
  private baseDir: "auto" | "ltr" | "rtl";
  private readOnly: boolean;
  private focused = false;
  private lineEls: HTMLDivElement[] = [];
  private lines: LineInfo[] = [];
  private caretEl!: HTMLDivElement;
  private selLayer!: HTMLDivElement;
  private diffAgainst: string | null = null;
  private mouseDown = false;
  private changeListeners: Array<() => void> = [];

  constructor(mount: HTMLElement, opts: EditorOptions = {}) {
    this.root = mount;
    this.buffer = new PieceTable(opts.initialText ?? "");
    this.baseDir = opts.baseDirection ?? "auto";
    this.readOnly = opts.readOnly ?? false;
    this.build();
    this.render();
  }

  // -------- public API --------
  getText(): string { return this.buffer.toString(); }
  setText(text: string): void {
    this.buffer = new PieceTable(text);
    this.history.clear();
    this.sel = collapsed(0);
    this.render();
    this.emitChange();
  }
  getSelection(): Selection { return { ...this.sel }; }
  setBaseDirection(d: "auto" | "ltr" | "rtl"): void { this.baseDir = d; this.render(); }
  setDiffAgainst(text: string | null): void { this.diffAgainst = text; this.render(); }
  onChange(fn: () => void): () => void {
    this.changeListeners.push(fn);
    return () => { this.changeListeners = this.changeListeners.filter(f => f !== fn); };
  }
  focus(): void { this.input.focus(); }

  // -------- setup --------
  private build(): void {
    this.root.classList.add("yamin-editor");
    this.root.setAttribute("tabindex", "0");
    this.root.innerHTML = "";

    this.content = document.createElement("div");
    this.content.className = "yamin-editor-content";
    this.root.appendChild(this.content);

    this.selLayer = document.createElement("div");
    this.selLayer.style.position = "absolute";
    this.selLayer.style.inset = "0";
    this.selLayer.style.pointerEvents = "none";
    this.content.appendChild(this.selLayer);

    this.caretEl = document.createElement("div");
    this.caretEl.className = "yamin-caret";
    this.caretEl.style.display = "none";
    this.content.appendChild(this.caretEl);

    this.input = document.createElement("textarea");
    this.input.className = "yamin-input";
    this.input.setAttribute("autocomplete", "off");
    this.input.setAttribute("autocorrect", "off");
    this.input.setAttribute("autocapitalize", "off");
    this.input.setAttribute("spellcheck", "false");
    this.root.appendChild(this.input);

    this.attachEvents();
  }

  private attachEvents(): void {
    this.root.addEventListener("mousedown", (e) => this.onMouseDown(e));
    window.addEventListener("mousemove", (e) => this.onMouseMove(e));
    window.addEventListener("mouseup", () => this.onMouseUp());

    this.input.addEventListener("focus", () => { this.focused = true; this.drawCaret(); });
    this.input.addEventListener("blur", () => { this.focused = false; this.drawCaret(); });

    this.input.addEventListener("keydown", (e) => this.onKeyDown(e));
    this.input.addEventListener("beforeinput", (e) => this.onBeforeInput(e));
    this.input.addEventListener("input", () => this.onInput());
    this.input.addEventListener("compositionstart", () => { /* IME composition uses input events */ });
    this.input.addEventListener("compositionend", () => this.onInput());

    this.input.addEventListener("copy", (e) => this.onCopy(e));
    this.input.addEventListener("cut", (e) => this.onCut(e));
    this.input.addEventListener("paste", (e) => this.onPaste(e));
  }

  // -------- rendering --------
  private computeLines(): void {
    const text = this.buffer.toString();
    const lines: LineInfo[] = [];
    let start = 0;
    let idx = 0;
    for (let i = 0; i <= text.length; i++) {
      if (i === text.length || text.charCodeAt(i) === 10) {
        lines.push({ index: idx++, start, end: i, text: text.substring(start, i) });
        start = i + 1;
      }
    }
    if (lines.length === 0) lines.push({ index: 0, start: 0, end: 0, text: "" });
    this.lines = lines;
  }

  private render(): void {
    this.computeLines();

    // Diff decorations, keyed by current-side line index.
    const changes = this.diffAgainst !== null
      ? diffLines(this.diffAgainst, this.buffer.toString())
      : null;
    const decoByBIndex = new Map<number, LineChange>();
    if (changes) {
      for (const c of changes) {
        if (c.kind === "add" || c.kind === "change" || c.kind === "equal") {
          decoByBIndex.set(c.b, c);
        }
      }
    }

    // Rebuild line elements. For a first cut we blow away and recreate;
    // future optimization: diff DOM.
    // Preserve selection/caret overlays.
    while (this.content.firstChild && this.content.firstChild !== this.selLayer) {
      this.content.removeChild(this.content.firstChild);
    }
    // Move selLayer + caret to end so lines render behind them.
    this.content.appendChild(this.selLayer);
    this.content.appendChild(this.caretEl);

    this.lineEls = [];
    for (const line of this.lines) {
      const el = document.createElement("div");
      el.className = "yamin-line";
      const dir = this.baseDir === "auto"
        ? detectBaseDirection(line.text, "ltr")
        : this.baseDir;
      el.setAttribute("dir", dir);
      el.dataset.lineIndex = String(line.index);

      const deco = decoByBIndex.get(line.index);
      if (deco && deco.kind === "add") {
        el.classList.add("yamin-diff-add-line");
        this.appendGutter(el, "+");
        this.appendText(el, line.text);
      } else if (deco && deco.kind === "change") {
        el.classList.add("yamin-diff-change-line");
        this.appendGutter(el, "~");
        this.appendIntraDiff(el, line.text, deco.intra, "added");
      } else {
        this.appendGutter(el, " ");
        this.appendText(el, line.text);
      }

      // Ensure empty lines have measurable height with a zero-width joiner.
      if (line.text.length === 0) {
        const spacer = document.createElement("span");
        spacer.textContent = "​";
        el.appendChild(spacer);
      }

      this.content.insertBefore(el, this.selLayer);
      this.lineEls.push(el);
    }

    // For removed lines from diff, insert a decoration line in position.
    if (changes) {
      // Build a map from current line index -> array of removed old-lines
      // that should render above it.
      const removedBefore = new Map<number, string[]>();
      let nextBIndex = 0;
      for (const c of changes) {
        if (c.kind === "remove") {
          const arr = removedBefore.get(nextBIndex) ?? [];
          arr.push(c.text);
          removedBefore.set(nextBIndex, arr);
        } else if (c.kind === "change") {
          // Also render the removed side above the change line for visual context.
          const arr = removedBefore.get(c.b) ?? [];
          arr.push(c.oldText);
          removedBefore.set(c.b, arr);
          nextBIndex = c.b + 1;
        } else {
          nextBIndex = c.b + 1;
        }
      }
      // Reinsert removed markers.
      for (const [b, texts] of removedBefore) {
        const anchor = this.lineEls[b] ?? this.selLayer;
        for (const t of texts) {
          const el = document.createElement("div");
          el.className = "yamin-line yamin-diff-remove-line";
          const dir = this.baseDir === "auto" ? detectBaseDirection(t, "ltr") : this.baseDir;
          el.setAttribute("dir", dir);
          this.appendGutter(el, "-");
          // Removed lines have no intra highlight of their own here; the
          // paired "change" line's intra covers the added side. Show the
          // whole removed text as removed for clarity.
          const span = document.createElement("span");
          span.className = "yamin-diff-remove-inline";
          span.textContent = t.length > 0 ? t : "​";
          el.appendChild(span);
          this.content.insertBefore(el, anchor);
        }
      }
    }

    this.drawSelection();
    this.drawCaret();
  }

  private appendGutter(el: HTMLElement, mark: string): void {
    const g = document.createElement("span");
    g.className = "yamin-gutter";
    g.textContent = mark;
    // Gutter is neutral — keep it out of bidi resolution by isolating.
    g.style.unicodeBidi = "isolate";
    g.setAttribute("dir", "ltr");
    el.appendChild(g);
  }

  private appendText(el: HTMLElement, text: string): void {
    if (text.length === 0) return;
    el.appendChild(document.createTextNode(text));
  }

  private appendIntraDiff(el: HTMLElement, text: string, intra: IntraDiff, side: "added" | "removed"): void {
    const ranges = side === "added" ? intra.added : intra.removed;
    const cls = side === "added" ? "yamin-diff-add-inline" : "yamin-diff-remove-inline";
    const sorted = [...ranges].sort((a, b) => a.start - b.start);
    let pos = 0;
    for (const r of sorted) {
      if (r.start > pos) el.appendChild(document.createTextNode(text.substring(pos, r.start)));
      const span = document.createElement("span");
      span.className = cls;
      span.textContent = text.substring(r.start, r.end);
      el.appendChild(span);
      pos = r.end;
    }
    if (pos < text.length) el.appendChild(document.createTextNode(text.substring(pos)));
  }

  // -------- geometry --------
  // Given a logical offset within a line, return client-rect x for caret.
  // We build a native Range over the line's text-node descendants and use
  // getClientRects — this returns bidi-correct visual coordinates.
  private offsetToClientRect(lineIdx: number, offsetInLine: number): DOMRect | null {
    const lineEl = this.lineEls[lineIdx];
    if (!lineEl) return null;
    const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    let acc = 0;
    // Skip gutter — the gutter is a text node too. Identify gutter by parent class.
    // Simpler: mark gutter with data attribute so we skip.
    while (node) {
      const parent = node.parentElement;
      if (parent && parent.classList.contains("yamin-gutter")) {
        node = walker.nextNode() as Text | null;
        continue;
      }
      const len = node.data.length;
      if (offsetInLine <= acc + len) {
        const local = offsetInLine - acc;
        const range = document.createRange();
        range.setStart(node, local);
        range.setEnd(node, local);
        const rects = range.getClientRects();
        if (rects.length > 0) return rects[0];
        // Fallback: rect of the node itself
        const r = node.parentElement!.getBoundingClientRect();
        return r;
      }
      acc += len;
      node = walker.nextNode() as Text | null;
    }
    // End-of-line: use rect after last text node, or the line itself.
    const lineRect = lineEl.getBoundingClientRect();
    return lineRect;
  }

  private lineOfOffset(offset: number): { line: LineInfo; offsetInLine: number } {
    for (const line of this.lines) {
      if (offset <= line.end) {
        return { line, offsetInLine: offset - line.start };
      }
    }
    const last = this.lines[this.lines.length - 1];
    return { line: last, offsetInLine: last.text.length };
  }

  // Hit-test: given client coordinates, return closest logical offset.
  private pointToOffset(clientX: number, clientY: number): number {
    // Find the line whose bounding rect vertically contains y (or closest).
    let bestLine: HTMLDivElement | null = null;
    let bestDist = Infinity;
    for (const el of this.lineEls) {
      const r = el.getBoundingClientRect();
      const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      if (dy < bestDist) { bestDist = dy; bestLine = el; if (dy === 0) break; }
    }
    if (!bestLine) return 0;
    const lineIdx = Number(bestLine.dataset.lineIndex);
    const line = this.lines[lineIdx];

    // Use caretPositionFromPoint / caretRangeFromPoint to get bidi-correct
    // logical offset within the line's DOM text.
    const cp = caretFromPoint(clientX, clientY);
    if (cp && bestLine.contains(cp.node)) {
      // Convert (node, offset) -> offset within the line's non-gutter text.
      const walker = document.createTreeWalker(bestLine, NodeFilter.SHOW_TEXT);
      let acc = 0;
      let node = walker.nextNode() as Text | null;
      while (node) {
        const parent = node.parentElement;
        const isGutter = parent && parent.classList.contains("yamin-gutter");
        if (node === cp.node) {
          if (isGutter) return line.start; // clicked in gutter → line start
          return line.start + acc + Math.min(cp.offset, node.data.length);
        }
        if (!isGutter) acc += node.data.length;
        node = walker.nextNode() as Text | null;
      }
    }
    // Fallback: line start.
    return line.start;
  }

  private drawCaret(): void {
    if (!this.focused || !isCollapsed(this.sel)) {
      this.caretEl.style.display = "none";
      return;
    }
    const { line, offsetInLine } = this.lineOfOffset(this.sel.head);
    const rect = this.offsetToClientRect(line.index, offsetInLine);
    if (!rect) { this.caretEl.style.display = "none"; return; }
    const contentRect = this.content.getBoundingClientRect();
    this.caretEl.style.display = "block";
    this.caretEl.style.left = `${rect.left - contentRect.left + this.content.scrollLeft}px`;
    this.caretEl.style.top = `${rect.top - contentRect.top + this.content.scrollTop}px`;
    this.caretEl.style.height = `${Math.max(rect.height, 16)}px`;
  }

  private drawSelection(): void {
    while (this.selLayer.firstChild) this.selLayer.removeChild(this.selLayer.firstChild);
    if (isCollapsed(this.sel)) return;
    const [from, to] = range(this.sel);
    const { line: startLine, offsetInLine: startOff } = this.lineOfOffset(from);
    const { line: endLine, offsetInLine: endOff } = this.lineOfOffset(to);

    const contentRect = this.content.getBoundingClientRect();

    for (let li = startLine.index; li <= endLine.index; li++) {
      const lineEl = this.lineEls[li];
      if (!lineEl) continue;
      const lineRect = lineEl.getBoundingClientRect();
      const lineTextLen = this.lines[li].text.length;
      const s = li === startLine.index ? startOff : 0;
      const e = li === endLine.index ? endOff : lineTextLen;

      const rects = this.rangeRects(li, s, e);
      for (const r of rects) {
        const div = document.createElement("div");
        div.className = "yamin-selection";
        div.style.left = `${r.left - contentRect.left + this.content.scrollLeft}px`;
        div.style.top = `${r.top - contentRect.top + this.content.scrollTop}px`;
        div.style.width = `${Math.max(r.width, 2)}px`;
        div.style.height = `${r.height}px`;
        this.selLayer.appendChild(div);
      }
      // Selection covering full line-break: show a trailing sliver.
      if (li < endLine.index && rects.length === 0) {
        const div = document.createElement("div");
        div.className = "yamin-selection";
        div.style.left = `${lineRect.left - contentRect.left + this.content.scrollLeft}px`;
        div.style.top = `${lineRect.top - contentRect.top + this.content.scrollTop}px`;
        div.style.width = `6px`;
        div.style.height = `${lineRect.height}px`;
        this.selLayer.appendChild(div);
      }
    }
  }

  private rangeRects(lineIdx: number, startInLine: number, endInLine: number): DOMRect[] {
    const lineEl = this.lineEls[lineIdx];
    if (!lineEl || startInLine === endInLine) return [];
    // Walk text nodes, skipping gutter, and build a Range spanning [start, end).
    const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
    let acc = 0;
    let startNode: Text | null = null; let startOff = 0;
    let endNode: Text | null = null; let endOff = 0;
    let node = walker.nextNode() as Text | null;
    while (node) {
      const parent = node.parentElement;
      if (parent && parent.classList.contains("yamin-gutter")) {
        node = walker.nextNode() as Text | null;
        continue;
      }
      const len = node.data.length;
      if (!startNode && startInLine <= acc + len) {
        startNode = node; startOff = startInLine - acc;
      }
      if (!endNode && endInLine <= acc + len) {
        endNode = node; endOff = endInLine - acc; break;
      }
      acc += len;
      node = walker.nextNode() as Text | null;
    }
    if (!startNode) return [];
    if (!endNode) { endNode = startNode; endOff = startNode.data.length; }
    const r = document.createRange();
    r.setStart(startNode, startOff);
    r.setEnd(endNode, endOff);
    return Array.from(r.getClientRects());
  }

  // -------- editing --------
  private replaceSelection(text: string): void {
    if (this.readOnly) return;
    const before: Selection = { ...this.sel };
    const [from, to] = range(this.sel);
    const time = performance.now();
    if (from !== to) {
      const removed = this.buffer.slice(from, to);
      this.buffer.remove(from, to - from);
      this.history.push({
        kind: "remove", offset: from, text: removed,
        before, after: collapsed(from), time,
      });
    }
    if (text.length > 0) {
      this.buffer.insert(from, text);
      const after = collapsed(from + text.length);
      this.history.push({
        kind: "insert", offset: from, text,
        before: collapsed(from), after, time: time + 0.001,
      });
      this.sel = after;
    } else {
      this.sel = collapsed(from);
    }
    this.render();
    this.emitChange();
  }

  private undo(): void {
    const e = this.history.popUndo();
    if (!e) return;
    if (e.kind === "insert") {
      this.buffer.remove(e.offset, e.text.length);
    } else {
      this.buffer.insert(e.offset, e.text);
    }
    this.sel = normalize(e.before, this.buffer.length);
    this.render();
    this.emitChange();
  }

  private redo(): void {
    const e = this.history.popRedo();
    if (!e) return;
    if (e.kind === "insert") {
      this.buffer.insert(e.offset, e.text);
    } else {
      this.buffer.remove(e.offset, e.text.length);
    }
    this.sel = normalize(e.after, this.buffer.length);
    this.render();
    this.emitChange();
  }

  // -------- input handling --------
  private onKeyDown(e: KeyboardEvent): void {
    const meta = e.ctrlKey || e.metaKey;
    if (meta && e.key === "z" && !e.shiftKey) { e.preventDefault(); this.undo(); return; }
    if (meta && (e.key === "y" || (e.key === "z" && e.shiftKey))) { e.preventDefault(); this.redo(); return; }
    if (meta && e.key === "a") {
      e.preventDefault();
      this.sel = { anchor: 0, head: this.buffer.length };
      this.render();
      return;
    }
    switch (e.key) {
      case "Backspace": e.preventDefault(); this.backspace(); return;
      case "Delete": e.preventDefault(); this.deleteForward(); return;
      case "Enter": e.preventDefault(); this.replaceSelection("\n"); return;
      case "Tab": e.preventDefault(); this.replaceSelection("  "); return;
      case "ArrowLeft": e.preventDefault(); this.moveHorizontal(-1, e.shiftKey); return;
      case "ArrowRight": e.preventDefault(); this.moveHorizontal(1, e.shiftKey); return;
      case "ArrowUp": e.preventDefault(); this.moveVertical(-1, e.shiftKey); return;
      case "ArrowDown": e.preventDefault(); this.moveVertical(1, e.shiftKey); return;
      case "Home": e.preventDefault(); this.moveLineEdge(-1, e.shiftKey); return;
      case "End": e.preventDefault(); this.moveLineEdge(1, e.shiftKey); return;
    }
  }

  private onBeforeInput(e: InputEvent): void {
    // Handle single-char input synchronously for lowest-latency typing.
    if (e.inputType === "insertText" && typeof e.data === "string") {
      e.preventDefault();
      this.replaceSelection(e.data);
    }
    // Composition (IME) is handled via input/compositionend.
  }

  private onInput(): void {
    // Drain anything the textarea captured (e.g. from IME composition end).
    const v = this.input.value;
    if (v.length > 0) {
      this.replaceSelection(v);
      this.input.value = "";
    }
  }

  private backspace(): void {
    if (this.readOnly) return;
    if (!isCollapsed(this.sel)) { this.replaceSelection(""); return; }
    const pos = this.sel.head;
    if (pos === 0) return;
    // Logical delete: previous UTF-16 unit. For surrogate pairs, remove both.
    let removeLen = 1;
    if (pos >= 2) {
      const hi = this.buffer.slice(pos - 2, pos - 1).charCodeAt(0);
      const lo = this.buffer.slice(pos - 1, pos).charCodeAt(0);
      if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) removeLen = 2;
    }
    const before: Selection = { ...this.sel };
    const removed = this.buffer.slice(pos - removeLen, pos);
    this.buffer.remove(pos - removeLen, removeLen);
    this.sel = collapsed(pos - removeLen);
    this.history.push({
      kind: "remove", offset: pos - removeLen, text: removed,
      before, after: { ...this.sel }, time: performance.now(),
    });
    this.render();
    this.emitChange();
  }

  private deleteForward(): void {
    if (this.readOnly) return;
    if (!isCollapsed(this.sel)) { this.replaceSelection(""); return; }
    const pos = this.sel.head;
    if (pos >= this.buffer.length) return;
    let removeLen = 1;
    if (pos + 2 <= this.buffer.length) {
      const hi = this.buffer.slice(pos, pos + 1).charCodeAt(0);
      const lo = this.buffer.slice(pos + 1, pos + 2).charCodeAt(0);
      if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) removeLen = 2;
    }
    const before: Selection = { ...this.sel };
    const removed = this.buffer.slice(pos, pos + removeLen);
    this.buffer.remove(pos, removeLen);
    this.history.push({
      kind: "remove", offset: pos, text: removed,
      before, after: { ...this.sel }, time: performance.now(),
    });
    this.render();
    this.emitChange();
  }

  // Arrow keys move in LOGICAL order per project spec — left arrow always
  // moves to the earlier offset. This is the correct choice for editing
  // code and mixed-language text where "logical previous" is a stable
  // concept while "visually previous" flips inside bidi runs.
  private moveHorizontal(dir: -1 | 1, extend: boolean): void {
    let head = this.sel.head + dir;
    if (head < 0) head = 0;
    if (head > this.buffer.length) head = this.buffer.length;
    // Surrogate pair step
    if (dir === -1 && head >= 1) {
      const lo = this.buffer.slice(head, head + 1).charCodeAt(0);
      if (lo >= 0xdc00 && lo <= 0xdfff && head > 0) head--;
    } else if (dir === 1 && head <= this.buffer.length - 1) {
      const lo = this.buffer.slice(head, head + 1).charCodeAt(0);
      if (lo >= 0xdc00 && lo <= 0xdfff && head < this.buffer.length) head++;
    }
    this.sel = extend ? { anchor: this.sel.anchor, head } : collapsed(head);
    this.render();
  }

  private moveVertical(dir: -1 | 1, extend: boolean): void {
    const { line, offsetInLine } = this.lineOfOffset(this.sel.head);
    const targetIdx = line.index + dir;
    if (targetIdx < 0 || targetIdx >= this.lines.length) return;
    const target = this.lines[targetIdx];
    const newOffInLine = Math.min(offsetInLine, target.text.length);
    const head = target.start + newOffInLine;
    this.sel = extend ? { anchor: this.sel.anchor, head } : collapsed(head);
    this.render();
  }

  private moveLineEdge(dir: -1 | 1, extend: boolean): void {
    const { line } = this.lineOfOffset(this.sel.head);
    const head = dir < 0 ? line.start : line.end;
    this.sel = extend ? { anchor: this.sel.anchor, head } : collapsed(head);
    this.render();
  }

  private onMouseDown(e: MouseEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    this.input.focus();
    const off = this.pointToOffset(e.clientX, e.clientY);
    this.sel = e.shiftKey ? { anchor: this.sel.anchor, head: off } : collapsed(off);
    this.mouseDown = true;
    this.render();
  }

  private onMouseMove(e: MouseEvent): void {
    if (!this.mouseDown) return;
    const off = this.pointToOffset(e.clientX, e.clientY);
    this.sel = { anchor: this.sel.anchor, head: off };
    this.render();
  }

  private onMouseUp(): void { this.mouseDown = false; }

  private onCopy(e: ClipboardEvent): void {
    const [from, to] = range(this.sel);
    if (from === to) return;
    e.preventDefault();
    e.clipboardData?.setData("text/plain", this.buffer.slice(from, to));
  }

  private onCut(e: ClipboardEvent): void {
    if (this.readOnly) return;
    const [from, to] = range(this.sel);
    if (from === to) return;
    e.preventDefault();
    e.clipboardData?.setData("text/plain", this.buffer.slice(from, to));
    this.replaceSelection("");
  }

  private onPaste(e: ClipboardEvent): void {
    if (this.readOnly) return;
    e.preventDefault();
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (text) this.replaceSelection(text);
  }

  private emitChange(): void {
    for (const fn of this.changeListeners) fn();
  }
}

interface CaretPos { node: Node; offset: number; }

function caretFromPoint(x: number, y: number): CaretPos | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (doc.caretPositionFromPoint) {
    const p = doc.caretPositionFromPoint(x, y);
    if (p) return { node: p.offsetNode, offset: p.offset };
  }
  if (doc.caretRangeFromPoint) {
    const r = doc.caretRangeFromPoint(x, y);
    if (r) return { node: r.startContainer, offset: r.startOffset };
  }
  return null;
}
