// Starts the geometry worker and exchanges messages with it.
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type AnnotateParams,
  AnnotateResult,
  type BuildParams,
  BuildResult,
  type CompareScanParams,
  CompareScanResult,
  type EstimateParams,
  EstimateResult,
  type Failure,
  InitializeResult,
  METHODS,
  PROTOCOL_VERSION,
  type PrintEstimateParams,
  PrintEstimateResult,
  ProgressParams,
  type RenderParams,
  RenderResult,
  Request,
  Response,
  type RpcError,
  type Stage,
  VERSION,
} from "@patina/protocol";
import type { z } from "zod";

const root = join(import.meta.dir, "../../..");
const windows = process.platform === "win32";

/**
 * What to type in a terminal to run Patina. The installers for macOS and Windows don't add it to the terminal's list of
 * programs, so then it is the whole path.
 */
export function commandName(
  program = isCompiled() ? realpathSync(process.execPath) : undefined,
  found = Bun.which("patina"),
): string {
  if (!program || (found && existsSync(found) && realpathSync(found) === program)) return "patina";
  // PowerShell runs a quoted path only after "&".
  return windows ? `& "${program}"` : `'${program.replaceAll("'", "'\\''")}'`;
}
const exe = (name: string) => (windows ? `${name}.exe` : name);

/** Where the parts of Patina are. Only code can choose this, so that no setting can replace the sandbox launcher. */
export type Installation = { program: string; sandbox: string; dotnet: string; repair: string };

const checkout: Installation = {
  program: join(root, "worker/src/Patina.Worker/bin/Release/net10.0", exe("patina-worker")),
  sandbox: join(root, "sandbox/target/release", exe("patina-sandbox")),
  dotnet: join(root, ".tools/dotnet"),
  repair: 'Run "bun run setup", then "bun run build".',
};

/** The folder written by scripts/package.ts, wherever it was moved to. */
export function packaged(folder: string): Installation {
  return {
    program: join(folder, "worker", exe("patina-worker")),
    sandbox: join(folder, exe("patina-sandbox")),
    dotnet: join(folder, "dotnet"),
    repair: "Patina's folder is incomplete. Replace it with a new copy, or install Patina again.",
  };
}

/**
 * Where the parts of Patina are for a core compiled into one program, as the desktop app's is. Only fixed places are
 * looked at, never a search up through folders, where anyone could have left a worker: the checkout it was compiled
 * from, if its development build named one, and then a packaged folder beside the program, in the app's Resources on
 * macOS, or in lib/patina-cad on Linux, where the .deb puts it. Never a setting.
 */
export function installationFor(executable: string, builtFrom?: string): Installation | undefined {
  if (builtFrom) {
    const fromCheckout = checkoutAt(builtFrom);
    if (existsSync(fromCheckout.program)) return fromCheckout;
  }
  const beside = dirname(executable);
  for (const folder of [beside, join(beside, "..", "Resources"), join(beside, "..", "lib", "patina-cad")]) {
    const fromPackage = packaged(folder);
    if ([fromPackage.program, fromPackage.dotnet, fromPackage.sandbox].every((it) => existsSync(it)))
      return fromPackage;
  }
  return undefined;
}

function checkoutAt(folder: string): Installation {
  return {
    program: join(folder, "worker/src/Patina.Worker/bin/Release/net10.0", exe("patina-worker")),
    sandbox: join(folder, "sandbox/target/release", exe("patina-sandbox")),
    dotnet: join(folder, ".tools/dotnet"),
    repair: checkout.repair,
  };
}

/** Whether this is Patina compiled into one program, as the desktop app's core is, rather than run from its source. */
export function isCompiled(): boolean {
  // Bun's own folder for a compiled program's files: /$bunfs on macOS and Linux, B:\~BUN on Windows.
  return import.meta.dir.startsWith("/$bunfs") || import.meta.dir.includes("~BUN");
}

/** Set by "bun run sidecar" in a checkout, as the checkout's folder. A release build leaves it out. */
declare const PATINA_BUILT_FROM: string | undefined;

/**
 * The checkout this file is in. Compiled into one program, the file has no folder on disk, so the installation is
 * found from the program instead.
 */
export function installed(): Installation {
  if (!isCompiled()) return checkout;
  const builtFrom = typeof PATINA_BUILT_FROM === "string" ? PATINA_BUILT_FROM : undefined;
  // A link to the program, such as one in /usr/local/bin, has nothing beside it.
  const program = realpathSync(process.execPath);
  return installationFor(program, builtFrom) ?? packaged(dirname(program));
}

/** Something the user should see. The message says what happened and what to do next. */
export class PatinaError extends Error {
  readonly details?: Failure;

  constructor(error: Pick<RpcError, "message" | "data">) {
    super(error.message);
    this.details = error.data;
  }
}

/** Only what .NET needs to start, so that a key or token in our own environment never reaches the worker. */
export function workerEnvironment(dotnet: string, source: Record<string, string | undefined> = process.env) {
  const allowed = ["SystemRoot", "TEMP", "TMP", "TMPDIR"];
  const kept = Object.entries(source).filter(([name, value]) => allowed.includes(name) && value !== undefined);
  return { ...(Object.fromEntries(kept) as Record<string, string>), DOTNET_ROOT: dotnet };
}

type Waiting = { resolve: (result: unknown) => void; reject: (error: Error) => void; onStage?: (stage: Stage) => void };

export class GeometryWorker {
  readonly #process: Bun.Subprocess<"pipe", "pipe", "inherit">;
  readonly #waiting = new Map<number, Waiting>();
  #lastId = 0;
  #versions: InitializeResult | undefined;

  private constructor({ program, sandbox, dotnet }: Installation) {
    this.#process = Bun.spawn([program, "--sandbox", sandbox], {
      env: workerEnvironment(dotnet),
      stdio: ["pipe", "pipe", "inherit"],
      // Its own process group, so Ctrl+C reaches only us and we can stop the build in order.
      detached: !windows,
      windowsHide: true,
    });
    this.#listen().catch((error) => this.#stopAll(error));
  }

  static async start(installation = installed()): Promise<GeometryWorker> {
    if (!existsSync(installation.program)) {
      throw new PatinaError({ message: `The geometry worker is missing. ${installation.repair}` });
    }
    // If the sandbox launcher is missing, the worker starts but refuses to build.
    const worker = new GeometryWorker(installation);
    try {
      const params = { protocolVersion: PROTOCOL_VERSION, clientVersion: VERSION };
      worker.#versions = await worker.#ask(METHODS.initialize, params, InitializeResult).answer;
      return worker;
    } catch (error) {
      await worker.close();
      throw error;
    }
  }

  /** The versions that affect results. */
  get versions(): InitializeResult {
    if (!this.#versions) throw new Error("The worker has not started.");
    return this.#versions;
  }

  build(params: BuildParams, onStage?: (stage: Stage) => void): { result: Promise<BuildResult>; cancel: () => void } {
    const { id, answer } = this.#ask(METHODS.build, params, BuildResult, onStage);
    return { result: answer, cancel: () => this.#send({ method: METHODS.cancel, params: { requestId: id } }) };
  }

  /** Runs a formula from the verification library, or lists them all when no formula is named. */
  estimate(params: EstimateParams): Promise<EstimateResult> {
    return this.#ask(METHODS.estimate, params, EstimateResult).answer;
  }

  /** Draws images of a part from its STL file. Runs no model code. */
  render(params: RenderParams): { result: Promise<RenderResult>; cancel: () => void } {
    const { id, answer } = this.#ask(METHODS.render, params, RenderResult);
    return { result: answer, cancel: () => this.#send({ method: METHODS.cancel, params: { requestId: id } }) };
  }

  /** Writes a part's voxels to a new file with text beside them. Runs no model code. */
  annotate(params: AnnotateParams): { result: Promise<AnnotateResult>; cancel: () => void } {
    const { id, answer } = this.#ask(METHODS.annotate, params, AnnotateResult);
    return { result: answer, cancel: () => this.#send({ method: METHODS.cancel, params: { requestId: id } }) };
  }

  /** Measures the supports of a saved part, and estimates the time and cost of printing it. */
  printEstimate(params: PrintEstimateParams): { result: Promise<PrintEstimateResult>; cancel: () => void } {
    const { id, answer } = this.#ask(METHODS.printEstimate, params, PrintEstimateResult);
    return { result: answer, cancel: () => this.#send({ method: METHODS.cancel, params: { requestId: id } }) };
  }

  /** Lays a scan of a printed part over the part, and finds where they differ. */
  compareScan(params: CompareScanParams): { result: Promise<CompareScanResult>; cancel: () => void } {
    const { id, answer } = this.#ask(METHODS.compareScan, params, CompareScanResult);
    return { result: answer, cancel: () => this.#send({ method: METHODS.cancel, params: { requestId: id } }) };
  }

  /** Stops anything still running and waits for the worker to end. */
  async close(): Promise<void> {
    await this.#process.stdin.end();
    await this.#process.exited;
  }

  #ask<T extends z.ZodType>(method: string, params: unknown, schema: T, onStage?: (stage: Stage) => void) {
    const id = ++this.#lastId;
    const answer = new Promise<unknown>((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject, onStage });
    }).then((result) => schema.parse(result));
    this.#send({ id, method, params });
    return { id, answer };
  }

  #send(message: Omit<Request, "jsonrpc">) {
    this.#process.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    this.#process.stdin.flush();
  }

  async #listen() {
    const decoder = new TextDecoder();
    let text = "";
    for await (const chunk of this.#process.stdout) {
      const lines = (text + decoder.decode(chunk, { stream: true })).split("\n");
      text = lines.pop() ?? "";
      for (const line of lines) this.#receive(JSON.parse(line));
    }
    const code = await this.#process.exited;
    this.#stopAll(new PatinaError({ message: `The geometry worker stopped (exit code ${code}). Try again.` }));
  }

  #receive(message: unknown) {
    const request = Request.safeParse(message);
    if (request.success) {
      if (request.data.method !== METHODS.progress) return;
      const { requestId, stage } = ProgressParams.parse(request.data.params);
      this.#waiting.get(requestId)?.onStage?.(stage);
      return;
    }
    const { id, result, error } = Response.parse(message);
    const waiting = id === null ? undefined : this.#waiting.get(id);
    if (id === null || !waiting) return;
    this.#waiting.delete(id);
    if (error) waiting.reject(new PatinaError(error));
    else waiting.resolve(result);
  }

  #stopAll(error: Error) {
    for (const { reject } of this.#waiting.values()) reject(error);
    this.#waiting.clear();
  }
}
