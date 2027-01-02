// The files in a project that the tools may change: the model and params.json. Nothing else is written here.
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** A refusal or mistake the agent can correct. The message says what happened and what to do next. */
export class ToolError extends Error {}

/** Same rule as a saved version's model file, because restoring a version writes to this name. */
const MODEL_FILE = /^[^/\\:]+\.cs$/i;
const PARAMETER_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Far more than any model needs, and small enough that a runaway agent can't fill the disk. */
export const MAX_MODEL_BYTES = 1_000_000;

export type Edit = { find: string; replace: string };

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** A project may come from someone else, so a link could point anywhere. */
async function refuseLink(path: string) {
  try {
    if ((await lstat(path)).isSymbolicLink())
      throw new ToolError(
        `${path} is a link. Patina only writes to ordinary files and folders. Ask the user to fix it.`,
      );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Writes beside the file and then renames, so that a build never reads half a file. */
async function replaceFile(path: string, text: string) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function modelFiles(project: string): Promise<string[]> {
  try {
    const entries = await readdir(join(project, "model"), { withFileTypes: true });
    return entries.filter((it) => (it.isFile() || it.isSymbolicLink()) && /\.cs$/i.test(it.name)).map((it) => it.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The one model file, or undefined when the project has none yet. */
async function currentModel(project: string): Promise<{ file: string; path: string } | undefined> {
  const folder = join(project, "model");
  await refuseLink(folder);
  const files = await modelFiles(project);
  if (files.length > 1)
    throw new ToolError(`${folder} has ${files.length} C# files (${files.join(", ")}). Ask the user to keep only one.`);
  const [file] = files;
  if (!file) return undefined;
  const path = join(folder, file);
  await refuseLink(path);
  return { file, path };
}

/**
 * Stands for one exact text of the model. Only an agent that knows all of that text gets it: from `read_project`, or after a change
 * to a text that it knew. So having it shows that nothing would be lost unread.
 */
export const revisionOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

/** The model as it is on disk, or undefined when the project has none yet. */
export async function readModel(project: string): Promise<{ file: string; text: string } | undefined> {
  const model = await currentModel(project);
  return model && { file: model.file, text: await readFile(model.path, "utf8") };
}

/**
 * Creates or changes the project's one model file. Give either the whole `code` or exact `edits`. Replacing a model
 * needs `replaces`, the revision that was read, because an agent can't know what it would lose from any other. Edits
 * don't need it, because they quote what they replace. Returns the file name and the new text, and whether the agent has shown
 * that it knows all of it.
 */
export async function writeModel(
  project: string,
  change: { file?: string; code?: string; edits?: Edit[]; replaces?: string },
): Promise<{ file: string; text: string; created: boolean; isKnown: boolean }> {
  if ((change.code === undefined) === (change.edits === undefined))
    throw new ToolError('Give either "code", the whole file, or "edits", not both.');
  if (change.file !== undefined && !MODEL_FILE.test(change.file))
    throw new ToolError(
      `"${change.file}" can't be a model file. Use a plain file name that ends in .cs, like Bracket.cs.`,
    );

  const current = await currentModel(project);
  if (current && change.file && change.file !== current.file)
    throw new ToolError(`The project's model is ${current.file}. Use that name, or leave "file" out.`);
  const file = current?.file ?? change.file;
  if (!file)
    throw new ToolError('The project has no model yet. Give "file", such as "Bracket.cs", and the whole "code".');
  const folder = join(project, "model");
  const path = join(folder, file);

  const before = current && (await readFile(path, "utf8"));
  let text: string;
  if (change.code !== undefined) text = before === undefined ? change.code : inStyleOf(before, change.code);
  else {
    if (before === undefined) throw new ToolError(`There is no ${file} to edit yet. Give the whole "code" instead.`);
    text = applyEdits(before, change.edits ?? []);
  }
  if (!text.trim()) throw new ToolError("The model can't be empty. Give the whole C# file.");
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_MODEL_BYTES)
    throw new ToolError(
      `The model would be ${bytes} bytes, more than the ${MAX_MODEL_BYTES} allowed. Make it shorter.`,
    );

  const mustMatch = change.code !== undefined || change.replaces !== undefined;
  const isCurrent = before === undefined || change.replaces === revisionOf(before);
  if (mustMatch && !isCurrent && change.edits)
    throw new ToolError(
      `Nothing was written. ${change.replaces} isn't the current revision of model/${file}, which has changed since.\nNext: send the same edits without "replaces". They don't need it, because each one has to find its text in the model as it is now. If one doesn't, call read_project.`,
    );
  if (mustMatch && !isCurrent)
    throw new ToolError(
      `Nothing was written. The project already has a model, model/${file}, and ${change.replaces === undefined ? "you didn't say which revision you read" : `${change.replaces} isn't its current revision`}. Replacing it could lose something the user needs, such as a hole.\nNext: call read_project. Then change the model with "edits", or give the whole "code" with everything that should stay, and the revision as "replaces".`,
    );

  await mkdir(folder, { recursive: true });
  const now = (await exists(path)) ? await readFile(path, "utf8") : undefined;
  if (now !== before)
    throw new ToolError(
      `Nothing was written. model/${file} changed at the same moment.\nNext: call read_project and try again.`,
    );
  await replaceFile(path, text);
  // With edits alone, the rest of the file could hold anything. A `replaces` that isn't right never gets this far.
  return { file, text, created: !current, isKnown: mustMatch };
}

const plainLines = (text: string) => text.replaceAll("\r\n", "\n");
/** The file's own line ending, going by the first. */
const lineEndingOf = (text: string) => (/\r?\n/.exec(text)?.[0] === "\r\n" ? "\r\n" : "\n");

/** New code with the line endings and byte order mark of the file it replaces, which the agent never sees. */
function inStyleOf(before: string, code: string): string {
  const mark = before.startsWith("\uFEFF") && !code.startsWith("\uFEFF") ? "\uFEFF" : "";
  return mark + plainLines(code).replaceAll("\n", lineEndingOf(before));
}

/**
 * Each `find` must appear exactly once, so that an edit can't land somewhere the agent didn't mean. Any line ending
 * matches any other, because the agent is only ever shown plain ones.
 */
export function applyEdits(text: string, edits: Edit[]): string {
  if (edits.length === 0) throw new ToolError('"edits" is empty. Give at least one { find, replace }.');
  let result = text;
  edits.forEach(({ find, replace }, index) => {
    const which = edits.length > 1 ? `Edit ${index + 1}: ` : "";
    if (!find) throw new ToolError(`${which}"find" is empty. Copy the exact text to replace from the model.`);
    const literal = plainLines(find).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(literal.replaceAll("\n", "\\r?\\n"), "g");
    const first = pattern.exec(result);
    if (!first)
      throw new ToolError(
        `${which}the text to find isn't in the model. Copy it exactly, including spaces. Nothing was changed.`,
      );
    pattern.lastIndex = first.index + 1;
    if (pattern.test(result))
      throw new ToolError(
        `${which}the text to find appears more than once. Include more of the lines around it. Nothing was changed.`,
      );
    const ending = lineEndingOf(first[0].includes("\n") ? first[0] : result);
    const inserted = plainLines(replace).replaceAll("\n", ending);
    result = result.slice(0, first.index) + inserted + result.slice(first.index + first[0].length);
  });
  return result;
}

export type ParameterValues = Record<string, number>;

/** params.json, or nothing when the project uses the model's defaults. */
export async function readParameters(project: string): Promise<ParameterValues> {
  const path = join(project, "params.json");
  await refuseLink(path);
  if (!(await exists(path))) return {};
  let content: unknown;
  try {
    content = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new ToolError(`${path} is not valid JSON. Ask the user to correct it.`);
  }
  const valid =
    typeof content === "object" &&
    content !== null &&
    !Array.isArray(content) &&
    Object.values(content).every((value) => typeof value === "number" && Number.isFinite(value));
  if (!valid)
    throw new ToolError(`${path} must map names to numbers, like { "Thickness": 6 }. Ask the user to correct it.`);
  return content as ParameterValues;
}

/**
 * Sets parameter values in params.json. `null` goes back to the model's default. The model itself checks the names
 * and ranges when it is built.
 */
export async function setParameters(
  project: string,
  changes: Record<string, number | null>,
): Promise<{ before: ParameterValues; after: ParameterValues }> {
  const names = Object.keys(changes);
  if (names.length === 0) throw new ToolError('"values" is empty. Give at least one name, like { "Thickness": 6 }.');
  for (const name of names) {
    if (!PARAMETER_NAME.test(name))
      throw new ToolError(`"${name}" can't be a parameter name. Use the name from the model, like Thickness.`);
    const value = changes[name];
    if (value !== null && !Number.isFinite(value))
      throw new ToolError(`${name} must be a number, or null to use the model's default.`);
  }
  const before = await readParameters(project);
  const after: ParameterValues = { ...before };
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) delete after[name];
    else after[name] = value;
  }
  const path = join(project, "params.json");
  if (Object.keys(after).length) await replaceFile(path, `${JSON.stringify(after, null, 2)}\n`);
  else await rm(path, { force: true });
  return { before, after };
}
