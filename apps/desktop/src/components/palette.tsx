"use client";

import { cn, Dialog } from "@patina/ui";
import { useEffect, useId, useMemo, useRef, useState } from "react";

export type Command = { label: string; detail?: string; run: () => void };

/** The commands whose words start with, or contain, every word typed. */
export function matching(commands: readonly Command[], text: string): Command[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return commands.filter((it) => {
    const all = `${it.label} ${it.detail ?? ""}`.toLowerCase();
    return words.every((word) => all.includes(word));
  });
}

/** Everything the window can do, found by typing (Ctrl or Cmd with K). It only presses what is on screen elsewhere. */
export function Palette({ commands, close }: { commands: readonly Command[]; close: () => void }) {
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const found = useMemo(() => matching(commands, text), [commands, text]);
  const chosen = Math.min(at, found.length - 1);
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.children[chosen]?.scrollIntoView?.({ block: "nearest" });
  }, [chosen]);
  const run = (command: Command | undefined) => {
    if (!command) return;
    close();
    // After the dialog has gone, so that the focus it gives back doesn't take the focus that the command moves.
    setTimeout(command.run);
  };
  return (
    <Dialog title="What do you want to do?" size="small" close={close}>
      <input
        data-first
        role="combobox"
        aria-label="Find a command"
        aria-expanded="true"
        aria-controls={id}
        aria-activedescendant={found[chosen] ? `${id}-${chosen}` : undefined}
        className="w-full rounded-md border border-seam bg-slag px-3 py-2 text-sm text-bone placeholder:text-ash"
        placeholder="Type to find it"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setAt(0);
        }}
        onKeyDown={(event) => {
          const to = { ArrowDown: chosen + 1, ArrowUp: chosen - 1 }[event.key];
          if (event.key === "Enter") run(found[chosen]);
          else if (to !== undefined && found.length) setAt((to + found.length) % found.length);
          else return;
          event.preventDefault();
        }}
      />
      <div ref={list} id={id} role="listbox" aria-label="Commands" className="mt-2 max-h-72 overflow-y-auto">
        {found.map((it, index) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the arrow keys and Enter work in the field above.
          <div
            key={it.label}
            id={`${id}-${index}`}
            role="option"
            tabIndex={-1}
            aria-selected={index === chosen}
            onClick={() => run(it)}
            onPointerMove={() => setAt(index)}
            className={cn("cursor-pointer rounded-md px-3 py-1.5 text-sm", index === chosen && "bg-slag")}
          >
            {it.label}
            {it.detail ? <span className="ml-2 text-xs text-ash">{it.detail}</span> : null}
          </div>
        ))}
        {found.length ? null : <p className="px-3 py-1.5 text-sm text-ash">Nothing by that name.</p>}
      </div>
    </Dialog>
  );
}
