// The only file that talks to Tauri. Everything else goes through `Bridge`, so that it can be tested without a window.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { PrintApi } from "@/components/print-dialog.tsx";
import type { ShareApi } from "@/components/version-dialogs.tsx";
import type { ProjectsApi, Recent } from "@/components/welcome.tsx";
import type { Bridge, CoreEvent } from "./session.ts";
import type { TerminalBridge, TerminalEvent } from "./terminal.ts";
import type { Offer, UpdatesApi } from "./updates.ts";

/** Whether the page is inside Patina's window, rather than a browser during development. */
export const inWindow = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const tauriBridge: Bridge = {
  send: (generation, line) => invoke("core_send", { generation, line }),
  listen: async (listener) => listen<CoreEvent>("core", (event) => listener(event.payload)),
};

/** The projects (#59, #235). The shell shows the system's own folder dialog, and remembers what was opened. */
export const projectsApi: ProjectsApi = {
  choose: () => invoke<string | null>("choose_project"),
  open: (path) => invoke<string>("open_project", { path }),
  /** Makes the example project in a new or empty folder, then opens it. */
  makeExample: (path) => invoke<string>("make_example", { path }),
  recent: () => invoke<Recent[]>("recent_projects"),
};
/** A version as a file (#212). The shell asks where, and Patina's own command writes it. */
export const shareApi: ShareApi & Pick<PrintApi, "compareScan"> = {
  share: (version, format) => invoke<string | null>("share_version", { version, format }),
  slice: (version) => invoke<string>("slice_version", { version }),
  compareScan: (version) => invoke<string | null>("compare_scan", { version }),
};
/** Whether this window shows only the part, as the terminal app opens it (#276). */
export const onlyPart = () => invoke<boolean>("only_part");
export const restartCore = () => invoke<void>("restart_core");
/** The window's own Approve (decision 36). Resolves with what was done, or fails with why nothing was approved. */
export const approveChange = (target: string, textHash: string) =>
  invoke<string>("approve_change", { target, textHash });
/** The core's last start or stop, for a window that opened after it. */
export const coreStatus = () => invoke<CoreEvent | null>("core_status");

/** Updates (#65). The shell asks GitHub, checks the signature, and installs only the version it showed. */
export const updatesApi: UpdatesApi = {
  version: () => invoke<string>("app_version"),
  check: () => invoke<Offer | null>("update_check"),
  install: (version) => invoke<string>("update_install", { version }),
  listen: async (listener) =>
    listen<{ received: number; total: number | null }>("update", (event) => listener(event.payload)),
};

/** The terminal panels' side of the shell (#53). */
export const terminalBridge: TerminalBridge = {
  open: (kind, cols, rows) => invoke<number>("terminal_open", { kind, cols, rows }),
  write: (id, data) => invoke("terminal_write", { id, data }),
  resize: (id, cols, rows) => invoke("terminal_resize", { id, cols, rows }),
  close: (id) => invoke("terminal_close", { id }),
  listen: async (listener) => listen<TerminalEvent>("terminal", (event) => listener(event.payload)),
};
