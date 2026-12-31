export type DiffLine = { kind: "same" | "added" | "removed"; text: string };

/** What changed between two short texts, line by line. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const split = (text: string) => text.replace(/\n$/, "").split("\n");
  const [a, b] = [split(before), split(after)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const same = (lines: string[]): DiffLine[] => lines.map((text) => ({ kind: "same", text }));
  const [x, y] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  const middle: DiffLine[] = [];
  let [i, j] = [0, 0];
  if (x.length * y.length <= 1_000_000) {
    // How many lines the rest of both still share, from each place on.
    const shared = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
    const at = (r: number, c: number) => shared[r]?.[c] ?? 0;
    for (let r = x.length - 1; r >= 0; r--) {
      for (let c = y.length - 1; c >= 0; c--) {
        const row = shared[r];
        if (row) row[c] = x[r] === y[c] ? at(r + 1, c + 1) + 1 : Math.max(at(r + 1, c), at(r, c + 1));
      }
    }
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) {
        middle.push({ kind: "same", text: x[i] ?? "" });
        i++;
        j++;
      } else if (at(i + 1, j) >= at(i, j + 1)) middle.push({ kind: "removed", text: x[i++] ?? "" });
      else middle.push({ kind: "added", text: y[j++] ?? "" });
    }
  }
  for (const text of x.slice(i)) middle.push({ kind: "removed", text });
  for (const text of y.slice(j)) middle.push({ kind: "added", text });
  return [...same(a.slice(0, start)), ...middle, ...same(a.slice(a.length - end))];
}
