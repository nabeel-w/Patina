import type { Mark } from "@patina/app-protocol";

/**
 * How a mark from the core is drawn. The core's label already says it in a word, such as "✓ Pass". Here the leading
 * symbol becomes an icon, so that a result is never shown by colour alone: it has an icon, a word and a colour.
 */
export const MARK_STYLE: Record<Mark, { icon: "pass" | "fail" | "doubt" | "none"; text: string; border: string }> = {
  pass: { icon: "pass", text: "text-verdigris", border: "border-verdigris" },
  fail: { icon: "fail", text: "text-crimson", border: "border-crimson" },
  doubt: { icon: "doubt", text: "text-amber", border: "border-amber" },
  none: { icon: "none", text: "text-ash", border: "border-seam" },
};

const SYMBOL = /^[✓✕?–-]\s*/u;

/** The word of a label, without the symbol the terminal app shows in its place. Never empty. */
export function wordOf(label: string, mark: Mark): string {
  const word = label.replace(SYMBOL, "").trim();
  if (word) return word;
  return { pass: "Pass", fail: "Fail", doubt: "Inconclusive", none: "Not checked" }[mark];
}
