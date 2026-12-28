"use client";

import { Button } from "@patina/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  bytesOf,
  endedText,
  TERMINAL_THEME,
  type TerminalBridge,
  type TerminalEvent,
  type TerminalKind,
} from "@/lib/terminal.ts";

type State = { status: "idle" } | { status: "starting" } | { status: "running" } | { status: "ended"; text: string };

/**
 * A program in a terminal (#53), drawn with xterm.js: what the person types goes to the program, and what it writes
 * comes back. It starts only when the person asks, because the program may use their subscription. xterm.js loads
 * only in the window, after the page.
 */
export function TerminalPanel({
  kind,
  bridge,
  intro,
  startLabel,
  ready,
  autoStart = false,
  ended,
}: {
  kind: TerminalKind;
  bridge: TerminalBridge;
  /** Said before the program starts: what it is, and anything to know first. */
  intro: ReactNode;
  startLabel: string;
  ready: boolean;
  /** Starts at once, for a step the person has just asked for by pressing its button. */
  autoStart?: boolean;
  /** Told when the program ends by itself, with its exit code. */
  ended?: (code: number | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const running = useRef<{ stop(): void } | undefined>(undefined);
  const [state, setState] = useState<State>({ status: "idle" });
  const [problem, setProblem] = useState<string>();

  const endedRef = useRef(ended);
  endedRef.current = ended;
  /** Set once the panel is gone, so that a program that starts after that is stopped at once rather than hidden. */
  const gone = useRef(false);
  useEffect(
    () => () => {
      gone.current = true;
      running.current?.stop();
    },
    [],
  );

  const start = async () => {
    running.current?.stop();
    running.current = undefined;
    setProblem(undefined);
    setState({ status: "starting" });
    const element = host.current;
    if (!element) return;
    const { Terminal } = await import("@xterm/xterm");
    const { FitAddon } = await import("@xterm/addon-fit");
    // The panel may have gone, or another step taken its place, while xterm.js loaded.
    if (gone.current) return;
    const terminal = new Terminal({
      theme: TERMINAL_THEME,
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      // A link that a program prints is never opened from the window, which would open it in a web view of Patina's.
      linkHandler: { activate: () => undefined },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    element.replaceChildren();
    terminal.open(element);
    fit.fit();

    let id: number | undefined;
    const early: TerminalEvent[] = [];
    const handle = (event: TerminalEvent) => {
      if (event.id !== id) return;
      if (event.event === "output") terminal.write(bytesOf(event.data));
      else {
        const text = endedText(event.code);
        terminal.write(`\r\n\x1b[2m[Patina] ${text}\x1b[0m\r\n`);
        setState({ status: "ended", text });
        endedRef.current?.(event.code);
      }
    };
    const unlisten = await bridge.listen((event) => (id === undefined ? early.push(event) : handle(event)));
    const resize = new ResizeObserver(() => {
      fit.fit();
      if (id !== undefined) void bridge.resize(id, terminal.cols, terminal.rows).catch(() => undefined);
    });
    const stop = () => {
      unlisten();
      resize.disconnect();
      if (id !== undefined) void bridge.close(id).catch(() => undefined);
      terminal.dispose();
    };
    try {
      id = await bridge.open(kind, terminal.cols, terminal.rows);
    } catch (error) {
      stop();
      element.replaceChildren();
      setProblem(error instanceof Error ? error.message : String(error));
      setState({ status: "idle" });
      return;
    }
    if (gone.current) {
      stop();
      return;
    }
    for (const event of early) handle(event);
    terminal.onData((data) => {
      if (id !== undefined) void bridge.write(id, data).catch(() => undefined);
    });
    resize.observe(element);
    running.current = { stop };
    setState((it) => (it.status === "starting" ? { status: "running" } : it));
    terminal.focus();
  };

  const begin = () =>
    void start().catch((error) => {
      running.current?.stop();
      running.current = undefined;
      setProblem(`The terminal couldn't start. ${error instanceof Error ? error.message : String(error)}`);
      setState({ status: "idle" });
    });
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoStart || !ready || autoStarted.current) return;
    autoStarted.current = true;
    begin();
  });

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      {state.status === "idle" ? <div className="text-sm text-ash">{intro}</div> : null}
      {problem ? (
        <p role="alert" className="text-sm text-amber">
          {problem}
        </p>
      ) : null}
      <div
        ref={host}
        className={state.status === "idle" ? "hidden" : "min-h-72 flex-1 overflow-hidden rounded-md bg-soot p-1"}
      />
      {state.status === "idle" || state.status === "ended" ? (
        <div className="flex items-center gap-2">
          <Button variant="primary" disabled={!ready} onClick={begin}>
            {state.status === "ended" ? `${startLabel} again` : startLabel}
          </Button>
          {state.status === "ended" ? <span className="text-xs text-ash">{state.text}</span> : null}
        </div>
      ) : null}
      {state.status === "running" ? (
        <div>
          <Button
            variant="ghost"
            onClick={() => {
              running.current?.stop();
              running.current = undefined;
              setState({ status: "ended", text: endedText(null) });
            }}
          >
            Stop it
          </Button>
        </div>
      ) : null}
    </div>
  );
}
