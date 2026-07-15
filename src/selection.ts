// Logical selection model. `anchor` is where the selection started,
// `head` is where the caret currently is. Both are UTF-16 offsets into
// the buffer's logical text. A collapsed selection (anchor === head) is
// just the caret.

export interface Selection {
  anchor: number;
  head: number;
}

export function collapsed(pos: number): Selection {
  return { anchor: pos, head: pos };
}

export function isCollapsed(sel: Selection): boolean {
  return sel.anchor === sel.head;
}

export function range(sel: Selection): [number, number] {
  return sel.anchor <= sel.head ? [sel.anchor, sel.head] : [sel.head, sel.anchor];
}

export function normalize(sel: Selection, max: number): Selection {
  const clamp = (n: number) => Math.max(0, Math.min(max, n));
  return { anchor: clamp(sel.anchor), head: clamp(sel.head) };
}
