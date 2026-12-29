import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { cn } from "./cn.ts";
import { IconButton } from "./icon-button.tsx";

// They hang from the top, not the middle, so that nothing moves from under the pointer when what is inside grows.
const SIZES = {
  small: "mx-auto mt-[12vh] mb-auto w-full max-w-md",
  medium: "mx-auto mt-[8vh] mb-auto w-full max-w-2xl",
  /** The whole window, for something to read with care. */
  full: "m-0 h-full max-h-none w-full max-w-none rounded-none border-0",
} as const;

/**
 * A window over the page, drawn by the web view's own `<dialog>`: the keyboard stays inside it, Escape closes it, and
 * the focus goes back to where it was. It starts at whatever has `data-first`, or at the title. What is in `footer` is always on screen, however long the rest is.
 */
export function Dialog({
  title,
  close,
  children,
  footer,
  size = "medium",
  scroll = true,
}: {
  title: ReactNode;
  close: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: keyof typeof SIZES;
  /** Whether the middle scrolls as one. A dialog with columns that scroll by themselves says no. */
  scroll?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const element = dialog.current;
    const before = document.activeElement;
    if (!element?.open) element?.showModal();
    const first = element?.querySelector<HTMLElement>("[data-first]") ?? element?.querySelector<HTMLElement>("h2");
    first?.focus();
    return () => {
      element?.close();
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={id}
      onCancel={(event) => {
        // React takes it away, so that what is inside can end first. A file field's own "cancel" isn't this one.
        if (event.target !== dialog.current) return;
        event.preventDefault();
        close();
      }}
      className={cn(
        "patina-enter max-h-[84vh] rounded-md border border-seam bg-iron p-0 text-bone backdrop:bg-soot backdrop:opacity-70",
        SIZES[size],
      )}
    >
      <div className={cn("flex flex-col", size === "full" ? "h-full" : "max-h-[84vh]")}>
        <header className="flex items-center justify-between gap-3 border-b border-seam px-4 py-2">
          <h2 id={id} tabIndex={-1} className="min-w-0 truncate font-semibold outline-none">
            {title}
          </h2>
          <IconButton icon={X} label="Close (Esc)" onClick={close} />
        </header>
        <div className={cn("relative min-h-0 flex-1", scroll && "overflow-y-auto p-4")}>{children}</div>
        {footer ? <footer className="border-t border-seam px-4 py-3">{footer}</footer> : null}
      </div>
    </dialog>
  );
}
