/**
 * The shortest line edit script between two files (Myers), bounded so that no file from a working
 * tree can make it run away. Pure.
 */

/** "eq" keeps a[a] as b[b], "del" drops a[a], "ins" adds b[b]. */
export type LineEdit = {
  readonly op: "eq" | "del" | "ins";
  readonly a: number;
  readonly b: number;
};

/**
 * Past this many edits the search stops and the differing middle counts as replaced, which is
 * still a correct script. The search keeps about MAX_EDITS² numbers.
 */
export const MAX_EDITS = 2000;

/** Equal lines get one number, so the search compares numbers and not strings. */
function intern(a: readonly string[], b: readonly string[]): readonly [Int32Array, Int32Array] {
  const ids = new Map<string, number>();
  const of = (line: string): number => {
    const known = ids.get(line);
    if (known !== undefined) return known;
    ids.set(line, ids.size);
    return ids.size - 1;
  };
  return [Int32Array.from(a, of), Int32Array.from(b, of)];
}

/** Whether diagonal k is reached from the one above it, by inserting, rather than by deleting. */
function inserts(v: Int32Array, mid: number, k: number, d: number): boolean {
  return k === -d || (k !== d && (v[mid + k - 1] ?? 0) < (v[mid + k + 1] ?? 0));
}

/** trace[d] holds, for diagonals -d-1..d+1, how far each had come before step d. */
function search(x: Int32Array, y: Int32Array): Int32Array[] | null {
  const n = x.length;
  const m = y.length;
  const max = Math.min(n + m, MAX_EDITS);
  const mid = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(mid - d - 1, mid + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let i = inserts(v, mid, k, d) ? (v[mid + k + 1] ?? 0) : (v[mid + k - 1] ?? 0) + 1;
      let j = i - k;
      while (i < n && j < m && x[i] === y[j]) {
        i++;
        j++;
      }
      v[mid + k] = i;
      if (i >= n && j >= m) return trace;
    }
  }
  return null;
}

/** Walks the trace back from the end; positions are shifted by `by`, the common prefix. */
function backtrack(trace: readonly Int32Array[], n: number, m: number, by: number): LineEdit[] {
  const out: LineEdit[] = [];
  let i = n;
  let j = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d] ?? new Int32Array();
    const k = i - j;
    const down = inserts(v, d + 1, k, d);
    const from = down ? k + 1 : k - 1;
    const prevI = d === 0 ? 0 : (v[d + 1 + from] ?? 0);
    const prevJ = d === 0 ? 0 : prevI - from;
    // Where step d landed before it followed equal lines to (i, j).
    const landI = d === 0 || down ? prevI : prevI + 1;
    const landJ = d === 0 || !down ? prevJ : prevJ + 1;
    while (i > landI && j > landJ) {
      i--;
      j--;
      out.push({ op: "eq", a: by + i, b: by + j });
    }
    if (d === 0) break;
    if (down) {
      j--;
      out.push({ op: "ins", a: by + i, b: by + j });
    } else {
      i--;
      out.push({ op: "del", a: by + i, b: by + j });
    }
  }
  return out.reverse();
}

export function lineDiff(a: readonly string[], b: readonly string[]): LineEdit[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  const room = Math.min(a.length, b.length) - head;
  while (tail < room && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const [x, y] = intern(a.slice(head, a.length - tail), b.slice(head, b.length - tail));

  const out: LineEdit[] = [];
  for (let i = 0; i < head; i++) out.push({ op: "eq", a: i, b: i });
  const trace = search(x, y);
  if (trace === null) {
    for (let i = 0; i < x.length; i++) out.push({ op: "del", a: head + i, b: head });
    for (let j = 0; j < y.length; j++) out.push({ op: "ins", a: head + x.length, b: head + j });
  } else {
    for (const edit of backtrack(trace, x.length, y.length, head)) out.push(edit);
  }
  for (let t = tail; t > 0; t--) out.push({ op: "eq", a: a.length - t, b: b.length - t });
  return out;
}
