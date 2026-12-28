// Ctrl+C on Windows, for build.e2e.ts. A signal would end the program there without telling it.
import { dlopen } from "bun:ffi";

const kernel = () =>
  dlopen("kernel32.dll", {
    FreeConsole: { returns: "i32" },
    AttachConsole: { args: ["u32"], returns: "i32" },
    SetConsoleCtrlHandler: { args: ["ptr", "i32"], returns: "i32" },
    GenerateConsoleCtrlEvent: { args: ["u32", "u32"], returns: "i32" },
  }).symbols;

/** A program can be started so that it and everything it starts ignore Ctrl+C. This ends that. */
export function listenToCtrlC() {
  kernel().SetConsoleCtrlHandler(null, 0);
}

/** Presses it in the console of another program. That takes a program of its own, which has to leave its console. */
export function pressCtrlC(id: number) {
  Bun.spawn([process.execPath, import.meta.path, String(id)], { windowsHide: true });
}

if (import.meta.main) {
  const { FreeConsole, AttachConsole, SetConsoleCtrlHandler, GenerateConsoleCtrlEvent } = kernel();
  FreeConsole();
  // It reaches every program on that console, so this one has to ignore it.
  const sent =
    AttachConsole(Number(process.argv[2])) && SetConsoleCtrlHandler(null, 1) && GenerateConsoleCtrlEvent(0, 0);
  process.exit(sent ? 0 : 1);
}
