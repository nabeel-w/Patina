// Builds a model with a packaged Patina, on a computer that has none of our tools (#16). It is compiled to one program,
// because such a computer has no Bun either. See .github/workflows/clean-computer.yml.
//
//   try <package folder> <model.cs>
import { existsSync } from "node:fs";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { hasSandbox } from "../packages/core/src/sandbox.ts";
import { GeometryWorker, type Installation, packaged } from "../packages/core/src/worker.ts";

const [folder, model] = process.argv.slice(2).map((path) => resolve(path));
if (!folder || !model) throw new Error("Usage: try <package folder> <model.cs>");

const windows = process.platform === "win32";
for (const tool of ["dotnet", "bun", "cargo", "node"]) {
  if (Bun.which(tool)) throw new Error(`This computer isn't clean: it has ${tool}.`);
}
if (windows) {
  const runtime = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "msvcp140.dll");
  console.log(`Microsoft Visual C++ runtime: ${existsSync(runtime) ? "installed" : "not installed"}`);
}

async function build(installation: Installation) {
  const worker = await GeometryWorker.start(installation);
  try {
    return await worker.build({
      modelPath: model as string,
      outputFolder: await mkdtemp(join(tmpdir(), "patina-")),
      voxelSizeMm: 0.5,
      parameters: {},
      limits: { timeSeconds: 120, memoryMb: 4096 },
    }).result;
  } finally {
    await worker.close();
  }
}

let installation = packaged(folder);
if (!hasSandbox()) {
  // The real worker refuses to build where there is no sandbox yet, so the test worker does it, with the same files.
  const refusal = await build(installation).then(
    () => undefined,
    (error: Error) => error.message,
  );
  if (!refusal?.includes("nothing was run"))
    throw new Error(`Expected the worker to refuse, but: ${refusal ?? "it built"}`);
  console.log("The packaged worker starts, and refuses to build without a sandbox.");
  installation = {
    ...installation,
    program: installation.program.replace("patina-worker", "patina-unprotected-worker"),
  };
}
const { volumeMm3, stlPath, timings } = await build(installation);
if (!(volumeMm3 > 39_000 && volumeMm3 < 40_000)) throw new Error(`The bracket measured ${volumeMm3} mm³.`);
console.log(`Built the bracket: ${volumeMm3.toFixed(1)} mm³, an STL of ${(await stat(stlPath)).size} bytes.`);
console.log(`Seconds: ${JSON.stringify(timings)}`);
