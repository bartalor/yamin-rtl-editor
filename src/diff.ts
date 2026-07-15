// Line-level diff (added/removed/changed) plus intra-line character diff
// for the "changed" lines. Uses Myers-style LCS in O(n*m); good enough for
// the scale a hand editor works at. For very large files this should move
// to a proper diff library later.

export type LineChange =
  | { kind: "equal"; a: number; b: number; text: string }
  | { kind: "add"; b: number; text: string }
  | { kind: "remove"; a: number; text: string }
  | { kind: "change"; a: number; b: number; oldText: string; newText: string; intra: IntraDiff };

export interface IntraDiff {
  // Ranges are in each side's local character offsets.
  removed: Array<{ start: number; end: number }>;
  added: Array<{ start: number; end: number }>;
}

function lcs<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): number[][] {
  const n = a.length, m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = eq(a[i], b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  return dp;
}

function splitLines(s: string): string[] {
  if (s === "") return [];
  const parts = s.split("\n");
  // Keep trailing "" if input ends in newline — we want to represent an empty
  // last line. But if input is just "abc" with no newline, don't fabricate one.
  return parts;
}

export function diffLines(oldText: string, newText: string): LineChange[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const dp = lcs(a, b, (x, y) => x === y);
  const out: LineChange[] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: "equal", a: i, b: j, text: a[i] });
      i++; j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      // Look ahead: if the next b-line matches a[i], this is an add rather than a change
      if (j + 1 <= b.length && dp[i][j + 1] > dp[i + 1][j]) {
        out.push({ kind: "add", b: j, text: b[j] });
        j++;
      } else {
        out.push({ kind: "remove", a: i, text: a[i] });
        i++;
      }
    } else {
      out.push({ kind: "add", b: j, text: b[j] });
      j++;
    }
  }
  while (i < a.length) { out.push({ kind: "remove", a: i, text: a[i] }); i++; }
  while (j < b.length) { out.push({ kind: "add", b: j, text: b[j] }); j++; }

  // Pair adjacent remove+add into "change" with intra-line diff.
  const merged: LineChange[] = [];
  for (let k = 0; k < out.length; k++) {
    const cur = out[k];
    const next = out[k + 1];
    if (cur.kind === "remove" && next && next.kind === "add") {
      merged.push({
        kind: "change",
        a: cur.a,
        b: next.b,
        oldText: cur.text,
        newText: next.text,
        intra: diffChars(cur.text, next.text),
      });
      k++;
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

export function diffChars(oldText: string, newText: string): IntraDiff {
  const a = Array.from(oldText);
  const b = Array.from(newText);
  const dp = lcs(a, b, (x, y) => x === y);
  const removed: Array<{ start: number; end: number }> = [];
  const added: Array<{ start: number; end: number }> = [];
  let i = 0, j = 0;
  let aOff = 0, bOff = 0;
  let curRem: { start: number; end: number } | null = null;
  let curAdd: { start: number; end: number } | null = null;
  const flush = () => {
    if (curRem) { removed.push(curRem); curRem = null; }
    if (curAdd) { added.push(curAdd); curAdd = null; }
  };
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      flush();
      aOff += a[i].length; bOff += b[j].length;
      i++; j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      const len = a[i].length;
      curRem = curRem ? { start: curRem.start, end: curRem.end + len } : { start: aOff, end: aOff + len };
      aOff += len; i++;
    } else {
      const len = b[j].length;
      curAdd = curAdd ? { start: curAdd.start, end: curAdd.end + len } : { start: bOff, end: bOff + len };
      bOff += len; j++;
    }
  }
  while (i < a.length) {
    const len = a[i].length;
    curRem = curRem ? { start: curRem.start, end: curRem.end + len } : { start: aOff, end: aOff + len };
    aOff += len; i++;
  }
  while (j < b.length) {
    const len = b[j].length;
    curAdd = curAdd ? { start: curAdd.start, end: curAdd.end + len } : { start: bOff, end: bOff + len };
    bOff += len; j++;
  }
  flush();
  return { removed, added };
}
