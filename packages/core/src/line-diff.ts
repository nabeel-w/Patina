// Which lines of a model changed between two versions (#56), for the desktop app. A plain longest common subsequence,
// which is enough for a model of a few hundred lines. Larger files are only said to differ.

export type DiffLine = { kind: "same" | "added" | "removed"; text: string } | { kind: "skipped"; count: number };

/** Beyond this many line pairs, the table would take too much memory, so the lines aren't matched. */
export const MOST_PAIRS = 4_000_000;
/** Unchanged lines kept around each change. */
export const CONTEXT = 3;

const linesOf = (text: string) => (text === "" ? [] : text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n"));

/**
 * The lines of `before` and `after`, each marked as removed, added or the same, with long runs of unchanged lines
 * replaced by how many there were. Undefined when the files are too large to match line by line.
 */
export function diffLines(before: string, after: string, context = CONTEXT): DiffLine[] | undefined {
  const [a, b] = [linesOf(before), linesOf(after)];
  // The same start and end are taken off first, so that a small edit to a large file stays cheap.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const [middleA, middleB] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  if ((middleA.length + 1) * (middleB.length + 1) > MOST_PAIRS) return undefined;

  // longest[i][j] is the length of the longest common subsequence of middleA from i and middleB from j.
  const width = middleB.length + 1;
  const longest = new Uint32Array((middleA.length + 1) * width);
  for (let i = middleA.length - 1; i >= 0; i--)
    for (let j = middleB.length - 1; j >= 0; j--)
      longest[i * width + j] =
        middleA[i] === middleB[j]
          ? (longest[(i + 1) * width + j + 1] as number) + 1
          : Math.max(longest[(i + 1) * width + j] as number, longest[i * width + j + 1] as number);

  const all: { kind: "same" | "added" | "removed"; text: string }[] = a.slice(0, start).map((text) => ({
    kind: "same",
    text,
  }));
  let [i, j] = [0, 0];
  while (i < middleA.length || j < middleB.length) {
    if (i < middleA.length && j < middleB.length && middleA[i] === middleB[j]) {
      all.push({ kind: "same", text: middleA[i++] as string });
      j++;
    } else if (
      i < middleA.length &&
      (j >= middleB.length || (longest[(i + 1) * width + j] as number) >= (longest[i * width + j + 1] as number))
    )
      all.push({ kind: "removed", text: middleA[i++] as string });
    else all.push({ kind: "added", text: middleB[j++] as string });
  }
  for (const text of a.slice(a.length - end)) all.push({ kind: "same", text });
  return collapse(all, context);
}

/** Runs of unchanged lines further than `context` from any change become one "skipped" line. */
function collapse(lines: { kind: "same" | "added" | "removed"; text: string }[], context: number): DiffLine[] {
  const near = new Array<boolean>(lines.length).fill(false);
  lines.forEach((line, index) => {
    if (line.kind === "same") return;
    for (let at = Math.max(0, index - context); at <= Math.min(lines.length - 1, index + context); at++)
      near[at] = true;
  });
  const out: DiffLine[] = [];
  let skipped = 0;
  lines.forEach((line, index) => {
    if (line.kind === "same" && !near[index]) {
      skipped++;
      return;
    }
    if (skipped) out.push({ kind: "skipped", count: skipped });
    skipped = 0;
    out.push(line);
  });
  if (skipped) out.push({ kind: "skipped", count: skipped });
  return out;
}
