import type { Mark } from "@patina/app-protocol";
import { Check, CircleHelp, Minus, X } from "lucide-react";
import { cn } from "./cn.ts";
import { MARK_STYLE, wordOf } from "./marks.ts";

const ICONS = { pass: Check, fail: X, doubt: CircleHelp, none: Minus } as const;

/** A result: an icon, a word and a colour, never the colour alone (docs/design.md). The word is the core's. */
export function ResultBadge({ mark, label, className }: { mark: Mark; label: string; className?: string }) {
  const style = MARK_STYLE[mark];
  const Icon = ICONS[style.icon];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-xs",
        style.text,
        style.border,
        className,
      )}
    >
      <Icon aria-hidden="true" size={12} strokeWidth={2.5} />
      <span>{wordOf(label, mark)}</span>
    </span>
  );
}
