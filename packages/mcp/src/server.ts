// Patina's tools over MCP (#30). The rules live here, not in a prompt, because an external agent writes its own
// prompts: no tool can approve a requirement or mark a design as passed.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CallToolResult, McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { examplesFor, format, reference, search } from "@patina/reference";
import { formatErrors, RequirementsStore } from "@patina/requirements";
import { z } from "zod";
import manifest from "../package.json" with { type: "json" };
import { type ParameterValues, readParameters, setParameters, ToolError, writeModel } from "./project.ts";

export type Stage = "compile" | "build" | "measure";

export type BuildRequest = { voxelSizeMm: number; parameters: ParameterValues };

export type Built = {
  ok: true;
  file: string;
  volumeMm3: number;
  sizeMm: [number, number, number];
  voxelSizeMm: number;
  seconds: number;
  /** Where the part was written. */
  stlPath: string;
  /** Every parameter value the model used. */
  parameters: { name: string; value: number }[];
  /** What the model printed, if anything. */
  log: string;
};

/**
 * `message` already says what went wrong, with any compile errors and their hints. `kind` is the worker's reason, such
 * as "compile" or "invalid_parameter", and `codes` the compile error codes, such as "CS1061" or "PATINA006".
 */
export type BuildFailed = { ok: false; message: string; kind?: FailureKind; codes: string[] };

/** Why the worker refused a build. The same names as FailureKind in packages/protocol. */
export type FailureKind =
  | "version_mismatch"
  | "not_initialized"
  | "model_not_found"
  | "compile"
  | "invalid_parameter"
  | "model_error"
  | "crashed"
  | "invalid_output"
  | "sandbox_unavailable"
  | "too_large"
  | "timed_out"
  | "out_of_memory"
  | "cancelled";

/** What the tools need from the core. Passed in, so that this package doesn't start workers or read versions itself. */
export interface Core {
  /** Builds the project's current model. Throws only for a mistake in Patina itself. */
  build(request: BuildRequest, onStage: (stage: Stage) => void, signal: AbortSignal): Promise<Built | BuildFailed>;
  /** Text describing what changed between two saved versions. Throws an error that says what to do if it can't. */
  compare(from: number, to: number): Promise<string>;
}

export type ServerOptions = {
  /** The project folder. The tools never read or write outside it, apart from Patina's own reference files. */
  project: string;
  core: Core;
};

const STAGES: Record<Stage, string> = { compile: "Compiling", build: "Building", measure: "Measuring" };
const DEFAULT_VOXEL_MM = 0.5;
/** What a model needs, which PicoGK's reference doesn't cover. Matches Patina.Sdk and "What a model can use" in docs/agent.md. */
export const MODEL_GUIDE = [
  "How to write a Patina model:",
  "- One C# file in model/, with exactly one class that implements Patina.Sdk.IDesign: Voxels Build(Library lib).",
  "  The class can't be nested or generic, and needs a public constructor that takes nothing. All lengths are in mm.",
  "- Put [MaxSize(x, y, z)] on the class: the largest box the part can fill, in mm, whatever its parameters are.",
  '- Each parameter is a public float, double or int field marked [Param("Label", Unit = "mm", Min = 1, Max = 10)].',
  "  Unit, Min and Max are optional. It can't be static, readonly or const, and it starts with a plain number, such",
  '  as "= 5f", within its Min and Max.',
  "- Make shapes that should be joined overlap, by 1 mm for example. Shapes that only touch stay separate pieces.",
  "- A model may use these namespaces and no others, not even ones inside them: PicoGK, PicoGK.Shapes, System (such",
  "  as MathF, Array, Random and Console.WriteLine), System.Numerics, System.Linq, System.Text, System.Globalization,",
  "  the collections and Patina.Sdk. So System.Text.Json and System.Text.RegularExpressions are refused.",
  "- Refused with the error PATINA006: files, the network, other programs, threads, reflection, raw memory, system",
  "  libraries, Environment, reading from Console, the date and time, PicoGK's viewer and a second Library.",
].join("\n");

const NOT_CHECKED =
  "Nothing has been checked against requirements.yaml, so this is not a pass. Only Patina's checks can decide that.";

/** Removes control characters, so that text from a model can't hide lines or move the cursor in a terminal. */
const printable = (text: string) => text.replace(/[^\P{C}\n\t]/gu, "\uFFFD");

const reply = (lines: string[], isError = false): CallToolResult => ({
  content: [{ type: "text", text: printable(lines.join("\n")) }],
  ...(isError ? { isError } : {}),
});

/** Turns a mistake the agent can correct into a reply instead of a protocol error, so the agent sees the advice. */
async function answer(work: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ToolError) return reply([error.message], true);
    throw error;
  }
}

/** The example bracket, which Patina's own tests build, as a model that is known to work. */
function exampleModel(): string {
  const path = join(import.meta.dir, "../../../examples/bracket/model/Bracket.cs");
  return readFileSync(path, "utf8").trimEnd();
}

/** A query about writing a model rather than about PicoGK, such as "IDesign" or "Param". */
const ABOUT_MODELS = /\b(idesign|params?|paramattribute|maxsize(attribute)?|sdk|patina|templates?|models?)\b/i;
/** Words that also fit PicoGK, so they get only a pointer when PicoGK has answers. */
const MAYBE_ABOUT_MODELS = /\b(designs?|parameters?)\b/i;

/** The material ids in Patina's material list, so that requirements can't name one that doesn't exist. */
export function materialIds(): string[] {
  const path = join(import.meta.dir, "../../../worker/src/Patina.Checks/Materials/materials.yaml");
  const content = Bun.YAML.parse(readFileSync(path, "utf8")) as { materials?: { id?: unknown }[] };
  const ids = (content.materials ?? []).map((material) => material.id).filter((id) => typeof id === "string");
  if (ids.length === 0) throw new Error(`${path} lists no materials.`);
  return ids as string[];
}

const valuesText = (values: ParameterValues) => {
  const entries = Object.entries(values);
  return entries.length ? entries.map(([name, value]) => `${name}=${value}`).join(" ") : "the model's defaults";
};

export function createServer({ project, core }: ServerOptions): McpServer {
  const server = new McpServer(
    { name: "patina", version: manifest.version },
    {
      instructions:
        "Patina designs parts as C# models that use PicoGK. Before writing a new model, call read_docs with " +
        '"template". Then: write_model, build, read the numbers, change the model or set_params, and build again. ' +
        "Requirements change only when the user approves a proposal, and only Patina's checks can pass a design.",
    },
  );
  const example = exampleModel();
  const requirements = new RequirementsStore(project, { materials: materialIds() });
  let building = false;

  server.registerTool(
    "read_docs",
    {
      title: "Search the PicoGK reference",
      description:
        'Searches the PicoGK reference for types and methods by name or description, such as "offset voxels" or ' +
        '"CalculateProperties". Give an example\'s name, such as "ShellAndOffset", to read its code. Use this ' +
        'before calling a PicoGK method you aren\'t sure exists. Ask for "template" to learn how a Patina model is ' +
        "written, with a working example.",
      inputSchema: z.object({
        query: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(20).optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, limit }) => {
      const named = reference.examples.find((it) => it.name.toLowerCase() === query.toLowerCase());
      if (named) return reply([`${named.name}: ${named.title}`, "", named.code.trimEnd()]);
      const fullGuide = [MODEL_GUIDE, "", "A working model:", "", example, ""];
      const hits = search(query, limit ?? 8);
      const aboutModels = ABOUT_MODELS.test(query) || (MAYBE_ABOUT_MODELS.test(query) && hits.length === 0);
      if (aboutModels && hits.length === 0)
        return reply([...fullGuide, "Next: write your model with write_model, then build it."]);
      const guide = aboutModels
        ? fullGuide
        : MAYBE_ABOUT_MODELS.test(query)
          ? ['To learn how a Patina model is written, ask for "template".', ""]
          : [];
      if (hits.length === 0)
        return reply([
          `Nothing in the PicoGK reference matches "${query}".`,
          "Next: try fewer or other words, such as a PicoGK type like Voxels, Lattice or Mesh.",
        ]);
      const examples = [...new Set(hits.flatMap((hit) => examplesFor(hit.name).map((it) => it.name)))];
      const next = examples.length
        ? `Next: read an example's code by giving its name, such as "${examples[0]}".`
        : "Next: write the model with these exact names, then build it.";
      return reply([
        ...guide,
        `${reference.package} ${reference.version}, ${hits.length} found:`,
        "",
        ...hits.map(format),
        "",
        next,
      ]);
    },
  );

  server.registerTool(
    "propose_requirements",
    {
      title: "Propose a change to the requirements",
      description:
        "Proposes a new requirements.yaml. Give the whole file and say why. Nothing changes until the user approves " +
        "it in Patina: no tool can approve it, and requirements.yaml is left as it is.",
      inputSchema: z.object({
        text: z.string().max(200_000),
        reason: z.string().trim().min(1).max(2_000),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ text, reason }) =>
      answer(async () => {
        const result = await requirements.propose(text, { proposedBy: "agent over MCP", reason });
        if (!result.ok) {
          const lines = [result.problem];
          if (result.errors?.length) lines.push(formatErrors(result.errors));
          return reply([...lines, `Next: ${result.fix}`], true);
        }
        const { id, changes } = result.proposal;
        const described = changes.map((change) => {
          const direction = change.direction ? ` (${change.direction})` : "";
          return `- ${change.description}${direction}`;
        });
        return reply([
          `Proposal ${id} is waiting for the user's approval. requirements.yaml has not changed.`,
          ...(described.length ? ["Changes:", ...described] : ["It changes nothing the checks use."]),
          "Next: tell the user what you proposed and why, and keep designing against the current requirements.",
        ]);
      }),
  );

  server.registerTool(
    "write_model",
    {
      title: "Write the model",
      description:
        'Creates or changes the project\'s one C# model file in model/. Give the whole file as "code", or ' +
        '"edits" that each replace text appearing exactly once. Give "file", such as "Bracket.cs", only for a ' +
        'new project. For a new model, read_docs "template" first. Then call build.',
      inputSchema: z.object({
        file: z.string().max(200).optional(),
        code: z.string().optional(),
        edits: z
          .array(z.object({ find: z.string(), replace: z.string() }))
          .max(50)
          .optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (change) =>
      answer(async () => {
        const { file, text, created } = await writeModel(project, change);
        const lines = text.split("\n").length;
        return reply([`${created ? "Created" : "Wrote"} model/${file} (${lines} lines).`, "Next: build it."]);
      }),
  );

  server.registerTool(
    "build",
    {
      title: "Build the model",
      description:
        "Compiles the model and turns it into voxels, then returns compile errors or the measured volume and size. " +
        'Reports progress, and stops if the request is cancelled. Uses params.json, with "parameters" overriding ' +
        "it for this build only. Start coarse, at 0.5 mm or more, and go finer only to confirm.",
      inputSchema: z.object({
        voxelSizeMm: z.number().positive().max(100).optional(),
        parameters: z.record(z.string(), z.number()).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ voxelSizeMm, parameters }, context) =>
      answer(async () => {
        if (building)
          return reply(["Another build is still running. Wait for it to finish, or cancel it, and try again."], true);
        building = true;
        try {
          const saved = await readParameters(project);
          const request = { voxelSizeMm: voxelSizeMm ?? DEFAULT_VOXEL_MM, parameters: { ...saved, ...parameters } };
          const result = await core.build(request, progress(context), context.mcpReq.signal);
          return describeBuild(result, saved, parameters ?? {});
        } finally {
          building = false;
        }
      }),
  );

  server.registerTool(
    "set_params",
    {
      title: "Set parameters",
      description:
        "Changes parameter values in params.json without editing the code. Give a number, or null to go back to " +
        "the model's default. The next build checks the names and ranges against the model.",
      inputSchema: z.object({ values: z.record(z.string(), z.number().nullable()) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ values }) =>
      answer(async () => {
        const { before, after } = await setParameters(project, values);
        return reply([
          `params.json was ${valuesText(before)}, and is now ${valuesText(after)}.`,
          "Next: build to see the effect.",
        ]);
      }),
  );

  server.registerTool(
    "compare",
    {
      title: "Compare two versions",
      description:
        "Reports what changed between two saved versions: model, requirements, parameters, volume and size, and any " +
        "setting that makes the numbers unfair to compare.",
      inputSchema: z.object({ from: z.number().int().positive(), to: z.number().int().positive() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ from, to }) => {
      try {
        const text = await core.compare(from, to);
        return reply([
          `Version ${from} → ${to}:`,
          text,
          "Next: keep the change that moved you towards the requirements.",
        ]);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return reply([message, 'Next: the user can list saved versions with "patina versions".'], true);
      }
    },
  );

  return server;
}

/** Sends a progress notification for each stage, when the client asked for them. */
function progress(context: ServerContext): (stage: Stage) => void {
  const token = context.mcpReq._meta?.progressToken;
  const order: Stage[] = ["compile", "build", "measure"];
  return (stage) => {
    if (token === undefined) return;
    const notification = {
      method: "notifications/progress" as const,
      params: {
        progressToken: token,
        progress: order.indexOf(stage),
        total: order.length,
        message: `${STAGES[stage]}…`,
      },
    };
    // Progress is a courtesy. A failed notification mustn't stop the build.
    context.mcpReq.notify(notification).catch(() => {});
  };
}

/**
 * Saved values that the worker named as the problem: in params.json, not overridden for this build, and named in the
 * message, as in 'no parameter called "Plate"' or 'Plate is 50 mm, but…'.
 */
function blamedSavedValues(message: string, saved: ParameterValues, overrides: ParameterValues): ParameterValues {
  const lines = message.split("\n");
  const named = (name: string) =>
    message.includes(`"${name}"`) || lines.some((line) => line.trimStart().startsWith(`${name} is `));
  return Object.fromEntries(Object.entries(saved).filter(([name]) => !Object.hasOwn(overrides, name) && named(name)));
}

/** The next step for a failed build, which depends on why it failed. */
function nextAfterFailure(result: BuildFailed, saved: ParameterValues, overrides: ParameterValues): string[] {
  if (result.kind === "compile") {
    if (result.codes.includes("PATINA006"))
      return ['Next: use only what a model may use, which read_docs "template" lists. Then build again.'];
    if (result.codes.length && result.codes.every((code) => code.startsWith("PATINA")))
      return ['Next: follow the rules for IDesign, [MaxSize] and [Param] in read_docs "template", then build again.'];
    return ["Next: fix these lines with write_model, using read_docs to find the real PicoGK names, then build again."];
  }
  if (result.kind === "invalid_parameter") {
    const blamed = blamedSavedValues(result.message, saved, overrides);
    if (Object.keys(blamed).length)
      return [
        `This value comes from params.json: ${valuesText(blamed)}.`,
        "Next: change it with set_params, or set it to null to use the model's default, then build again.",
      ];
  }
  return ["Next: change the model or its parameters as the message says, then build again."];
}

function describeBuild(
  result: Built | BuildFailed,
  saved: ParameterValues,
  overrides: ParameterValues,
): CallToolResult {
  if (!result.ok) return reply([result.message, ...nextAfterFailure(result, saved, overrides)], true);
  const size = result.sizeMm.map((length) => length.toFixed(1)).join(" × ");
  const values = result.parameters.map((it) => `${it.name}=${it.value}`);
  const lines = [
    `Built ${result.file} at ${result.voxelSizeMm} mm voxels in ${result.seconds.toFixed(1)} s.`,
    `Volume      ${result.volumeMm3.toFixed(1)} mm³`,
    `Size        ${size} mm`,
    ...(values.length ? [`Parameters  ${values.join(" ")}`] : []),
    `Part        ${result.stlPath}`,
  ];
  if (result.log.trim()) lines.push("The model printed:", result.log.trimEnd());
  lines.push(
    NOT_CHECKED,
    'Next: change the model or parameters and build again, or ask the user to save this version with "patina save".',
  );
  return reply(lines);
}
