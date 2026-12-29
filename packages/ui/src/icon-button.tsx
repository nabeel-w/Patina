import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "./cn.ts";

/** A button that is only an icon. Its label is what a screen reader says, and what shows when the pointer rests on it. */
export function IconButton({
  icon: Icon,
  label,
  size = 16,
  className,
  ...props
}: Omit<ComponentProps<"button">, "children"> & { icon: LucideIcon; label: string; size?: number }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-transparent text-ash transition-colors hover:bg-slag hover:text-bone disabled:cursor-not-allowed disabled:opacity-60 aria-pressed:border-seam aria-pressed:bg-slag aria-pressed:text-bone",
        className,
      )}
      {...props}
    >
      <Icon aria-hidden="true" size={size} />
    </button>
  );
}
