import type { LucideIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cn } from "./cn.ts";

export type MenuItem = {
  label: string;
  /** A second line, such as a folder's path. */
  detail?: string;
  icon?: LucideIcon;
  disabled?: boolean;
  select: () => void;
};

const entriesOf = (root: HTMLElement | null) =>
  [...(root?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])].filter((it) => !it.disabled);

/** A button that opens a list of things to do. The arrow keys move in it, and Escape closes it. */
export function Menu({
  children,
  label,
  items,
  align = "left",
  className,
  disabled,
}: {
  children: ReactNode;
  /** What the button is called, when its content isn't enough. */
  label?: string;
  items: readonly MenuItem[];
  align?: "left" | "right";
  className?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    entriesOf(root.current)[0]?.focus();
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const keys = (event: React.KeyboardEvent) => {
    if (!open) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      close();
      return;
    }
    const all = entriesOf(root.current);
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
    if (to === undefined || !all.length) return;
    event.preventDefault();
    all[(to + all.length) % all.length]?.focus();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only hears the keys of the button and entries inside it.
    <div ref={root} className="relative" onKeyDown={keys}>
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        {...(label ? { "aria-label": label, title: label } : {})}
        disabled={disabled}
        onClick={() => setOpen((it) => !it)}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-md border border-seam bg-slag px-3 py-1.5 text-sm font-medium whitespace-nowrap text-bone transition-colors hover:border-ash disabled:cursor-not-allowed disabled:opacity-60",
          className,
        )}
      >
        {children}
      </button>
      {open ? (
        <div
          id={id}
          role="menu"
          aria-label={label}
          className={cn(
            "patina-enter absolute top-full z-30 mt-1 max-h-96 w-72 overflow-y-auto rounded-md border border-seam bg-slag p-1 shadow-lg",
            align === "right" ? "right-0" : "left-0",
          )}
        >
          {items.map(({ label: name, detail, icon: Icon, disabled: off, select }) => (
            <button
              key={`${name}|${detail ?? ""}`}
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={off}
              onClick={() => {
                close();
                select();
              }}
              className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-bone hover:bg-iron focus:bg-iron disabled:cursor-not-allowed disabled:opacity-60"
            >
              {Icon ? <Icon aria-hidden="true" size={16} className="mt-0.5 shrink-0 text-ash" /> : null}
              <span className="min-w-0">
                <span className="block truncate">{name}</span>
                {detail ? <span className="block truncate text-xs text-ash">{detail}</span> : null}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
