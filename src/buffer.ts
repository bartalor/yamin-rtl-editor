// Piece-table text buffer. Logical offsets are UTF-16 code units, matching
// JS string indexing. All edits produce new pieces; original text is never
// mutated, which makes undo/redo cheap.

type Source = "original" | "add";

interface Piece {
  source: Source;
  start: number; // offset into the source buffer
  length: number;
}

export class PieceTable {
  private original: string;
  private add: string = "";
  private pieces: Piece[] = [];
  private _length: number = 0;

  constructor(initial: string = "") {
    this.original = initial;
    if (initial.length > 0) {
      this.pieces.push({ source: "original", start: 0, length: initial.length });
      this._length = initial.length;
    }
  }

  get length(): number {
    return this._length;
  }

  toString(): string {
    let out = "";
    for (const p of this.pieces) {
      const src = p.source === "original" ? this.original : this.add;
      out += src.substr(p.start, p.length);
    }
    return out;
  }

  slice(start: number, end: number): string {
    start = Math.max(0, Math.min(this._length, start));
    end = Math.max(start, Math.min(this._length, end));
    if (start === end) return "";
    let out = "";
    let pos = 0;
    for (const p of this.pieces) {
      const pStart = pos;
      const pEnd = pos + p.length;
      if (pEnd <= start) { pos = pEnd; continue; }
      if (pStart >= end) break;
      const from = Math.max(0, start - pStart);
      const to = Math.min(p.length, end - pStart);
      const src = p.source === "original" ? this.original : this.add;
      out += src.substr(p.start + from, to - from);
      pos = pEnd;
    }
    return out;
  }

  // Locate piece index containing logical offset (or that starts at it).
  private locate(offset: number): { index: number; pieceOffset: number; pos: number } {
    let pos = 0;
    for (let i = 0; i < this.pieces.length; i++) {
      const p = this.pieces[i];
      if (offset <= pos + p.length) {
        return { index: i, pieceOffset: offset - pos, pos };
      }
      pos += p.length;
    }
    return { index: this.pieces.length, pieceOffset: 0, pos };
  }

  insert(offset: number, text: string): void {
    if (text.length === 0) return;
    offset = Math.max(0, Math.min(this._length, offset));
    const addStart = this.add.length;
    this.add += text;
    const newPiece: Piece = { source: "add", start: addStart, length: text.length };

    const loc = this.locate(offset);
    if (loc.index === this.pieces.length) {
      this.pieces.push(newPiece);
    } else if (loc.pieceOffset === 0) {
      this.pieces.splice(loc.index, 0, newPiece);
    } else {
      const p = this.pieces[loc.index];
      const left: Piece = { source: p.source, start: p.start, length: loc.pieceOffset };
      const right: Piece = {
        source: p.source,
        start: p.start + loc.pieceOffset,
        length: p.length - loc.pieceOffset,
      };
      this.pieces.splice(loc.index, 1, left, newPiece, right);
    }
    this._length += text.length;
  }

  remove(offset: number, length: number): string {
    if (length <= 0) return "";
    offset = Math.max(0, Math.min(this._length, offset));
    length = Math.min(length, this._length - offset);
    if (length === 0) return "";
    const removed = this.slice(offset, offset + length);

    const startLoc = this.locate(offset);
    const endLoc = this.locate(offset + length);

    const startPiece = this.pieces[startLoc.index];
    const endPiece = this.pieces[endLoc.index];

    const newPieces: Piece[] = [];
    if (startLoc.pieceOffset > 0) {
      newPieces.push({
        source: startPiece.source,
        start: startPiece.start,
        length: startLoc.pieceOffset,
      });
    }
    if (endLoc.index < this.pieces.length && endLoc.pieceOffset < endPiece.length) {
      newPieces.push({
        source: endPiece.source,
        start: endPiece.start + endLoc.pieceOffset,
        length: endPiece.length - endLoc.pieceOffset,
      });
    }

    const deleteCount = Math.min(this.pieces.length, endLoc.index + 1) - startLoc.index;
    this.pieces.splice(startLoc.index, deleteCount, ...newPieces);
    this._length -= length;
    return removed;
  }

  // Line index built lazily. Simple O(n) scan; fine for a first cut.
  lineOffsets(): number[] {
    const offs: number[] = [0];
    const text = this.toString();
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) offs.push(i + 1);
    }
    return offs;
  }
}
