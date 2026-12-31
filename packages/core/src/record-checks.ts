// Keeps each check that an agent asks for during a benchmark try, with the model it checked (#40). Only the benchmark
// turns this on. The files are for reading afterwards: Patina judges the final model itself.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Core } from "@patina/mcp";
import { ProjectVersions } from "./versions.ts";

/** Takes the next free number, also when an agent has started the tools twice. */
async function writeNext(folder: string, content: unknown): Promise<string> {
  for (let number = 1; ; number++) {
    const name = String(number).padStart(4, "0");
    try {
      await writeFile(join(folder, `${name}.json`), `${JSON.stringify(content, null, 2)}\n`, { flag: "wx" });
      return name;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

export function recordChecks(core: Core, project: string, folder: string): Core {
  const versions = new ProjectVersions(project);
  return {
    command: core.command,
    build: (...args) => core.build(...args),
    compare: (...args) => core.compare(...args),
    estimate: (...args) => core.estimate(...args),
    render: (...args) => core.render(...args),
    restoreBest: () => core.restoreBest(),
    keepConcept: (shape) => core.keepConcept(shape),
    async check(request, onStage, signal) {
      const startedAt = new Date().toISOString();
      const model = await versions.currentModel().catch(() => undefined);
      const saved = await versions.currentParameters().catch(() => ({}));
      const result = await core.check(request, onStage, signal);
      const outcome = result.ok
        ? {
            voxelSizeMm: result.voxelSizeMm,
            summary: result.summary,
            results: result.results ?? [],
            notes: result.notes,
          }
        : { problem: result.message, kind: result.kind };
      const parameters = { ...saved, ...request.parameters };
      try {
        const name = await writeNext(folder, { startedAt, asked: request, parameters, ok: result.ok, ...outcome });
        if (model) await writeFile(join(folder, `${name}.cs`), model.text, { flag: "wx" });
      } catch (error) {
        // The agent's check is worth more than its record.
        console.error(`This check couldn't be recorded. ${error instanceof Error ? error.message : error}`);
      }
      return result;
    },
  };
}
