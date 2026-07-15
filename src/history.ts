// Edit history at the buffer level (not DOM level). Each entry records
// enough to invert itself. Coalescing merges consecutive single-char
// insertions/deletions within a short time window, so typing a word
// undoes as one action instead of one letter at a time.

import type { Selection } from "./selection.js";

export type Edit =
  | { kind: "insert"; offset: number; text: string; before: Selection; after: Selection; time: number }
  | { kind: "remove"; offset: number; text: string; before: Selection; after: Selection; time: number };

const COALESCE_MS = 500;

export class History {
  private undoStack: Edit[] = [];
  private redoStack: Edit[] = [];

  push(edit: Edit): void {
    const top = this.undoStack[this.undoStack.length - 1];
    if (top && this.canCoalesce(top, edit)) {
      this.undoStack[this.undoStack.length - 1] = this.merge(top, edit);
    } else {
      this.undoStack.push(edit);
    }
    this.redoStack.length = 0;
  }

  private canCoalesce(a: Edit, b: Edit): boolean {
    if (a.kind !== b.kind) return false;
    if (b.time - a.time > COALESCE_MS) return false;
    if (a.kind === "insert" && b.kind === "insert") {
      // b picks up right where a's inserted text ends
      return b.offset === a.offset + a.text.length && !/\s/.test(b.text);
    }
    if (a.kind === "remove" && b.kind === "remove") {
      // Backspace: b removes the char just before a's removal
      return b.offset + b.text.length === a.offset;
    }
    return false;
  }

  private merge(a: Edit, b: Edit): Edit {
    if (a.kind === "insert" && b.kind === "insert") {
      return { ...a, text: a.text + b.text, after: b.after, time: b.time };
    }
    // remove + remove (backspace stream)
    return { ...a, offset: b.offset, text: b.text + a.text, after: b.after, time: b.time };
  }

  popUndo(): Edit | undefined {
    const e = this.undoStack.pop();
    if (e) this.redoStack.push(e);
    return e;
  }

  popRedo(): Edit | undefined {
    const e = this.redoStack.pop();
    if (e) this.undoStack.push(e);
    return e;
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}
