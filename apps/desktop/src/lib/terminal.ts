// Terminal panels (#53): what the window says to the shell, and hears from it, about a program running in a
// pseudo-terminal. Tests stand in for the shell through `TerminalBridge`.

/** The account steps in the settings, each run by Patina's own command, so that a key never passes through the page. */
export type AccountStep =
  `keys-set:${string}` | `keys-remove:${string}` | "chatgpt-sign-in" | "chatgpt-sign-out" | "claude-disconnect";

/** The only programs a panel can run. The shell decides what each of them is, and refuses any other name. */
export type TerminalKind = "claude" | "chat" | "review" | AccountStep;

/** What the shell sends as the "terminal" event. `data` is the program's output in base64. */
export type TerminalEvent =
  { event: "output"; id: number; data: string } | { event: "exited"; id: number; code: number | null };

export type TerminalBridge = {
  /** Starts the program in the open project. Resolves with the panel's id, or fails with a message for the person. */
  open(kind: TerminalKind, cols: number, rows: number): Promise<number>;
  write(id: number, data: string): Promise<void>;
  resize(id: number, cols: number, rows: number): Promise<void>;
  close(id: number): Promise<void>;
  listen(listener: (event: TerminalEvent) => void): Promise<() => void>;
};

/** Bytes from base64, as the program wrote them, so that a character split across two events still joins up. */
export function bytesOf(data: string): Uint8Array {
  return Uint8Array.from(atob(data), (it) => it.charCodeAt(0));
}

/** How a program's end is told in its panel, in Patina's voice rather than the program's. */
export function endedText(code: number | null): string {
  if (code === 0) return "It has finished.";
  if (code === null) return "It was stopped.";
  return `It stopped with code ${code}.`;
}

/** The terminal's colours, from Patina's palette. */
export const TERMINAL_THEME = {
  background: "#12100E",
  foreground: "#F2E6D5",
  cursor: "#E06C36",
  cursorAccent: "#12100E",
  selectionBackground: "#3A322B",
} as const;
