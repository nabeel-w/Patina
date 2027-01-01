// Stand-ins for the tests of several agents (#265): a model that makes one shape as an agent would, and a build without
// the geometry worker.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Model, Reply, Request } from "@patina/agent";
import type { RequirementResult } from "@patina/protocol";
import { hashText, RequirementsStore } from "@patina/requirements";
import type { runBuild } from "./build.ts";

export const REQUIREMENTS = "not_covered: []\nrequirements:\n  - { check: mass, max: 30, unit: g }\n";

/** A project with requirements that the user approved, and a design. */
export async function makeProject(folder: string) {
  await mkdir(join(folder, "model"));
  await writeFile(join(folder, "model", "Part.cs"), "// the user's own\n");
  await writeFile(join(folder, "params.json"), '{ "Plate": 5 }\n');
  await writeFile(join(folder, "requirements.yaml"), REQUIREMENTS);
  const by = { approvedBy: "user", shownTextHash: hashText(REQUIREMENTS) };
  const approved = await new RequirementsStore(folder).approveAsIs(by);
  if (!approved.ok) throw new Error(approved.problem);
}

export type Built = { folder: string; modelPath: string };

/** Passes everything. `during` runs while it builds. */
export const passing =
  (seen: Built[] = [], during: (signal: AbortSignal) => Promise<void> = async () => {}): typeof runBuild =>
  async (params, signal, onStage) => {
    seen.push({ folder: params.outputFolder, modelPath: params.modelPath });
    onStage?.("build");
    await during(signal);
    const [stlPath, vdbPath] = [join(params.outputFolder, "part.stl"), join(params.outputFolder, "part.vdb")];
    await Promise.all([writeFile(stlPath, "solid part"), writeFile(vdbPath, "voxels")]);
    const { voxelSizeMm } = params;
    const checks = (params.requirements?.list ?? []).map(
      (requirement): RequirementResult => ({
        requirement,
        outcome: "pass",
        values: [0.02],
        unit: "kg",
        explanation: "It was weighed.",
        method: "By hand",
        voxelSizeMm,
      }),
    );
    return {
      result: {
        volumeMm3: 1200,
        bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 60, y: 40, z: 5 } },
        voxelSizeMm,
        parameters: [{ name: "Plate", label: "Plate", default: 4, value: params.parameters.Plate ?? 4 }],
        vdbPath,
        stlPath,
        timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
        regions: [],
        checks,
        log: "",
      },
      versions: { protocolVersion: 3, workerVersion: "0.0.0", dotnetVersion: "10.0.0", picogkVersion: "2.4.1" },
    };
  };

export const IDEAS = [
  { name: "Two ribs", idea: "They carry the load to the wall." },
  { name: "Closed box", idea: "Thin walls far from the middle." },
  { name: "Lattice", idea: "A light core between two skins." },
];

export const reply = (text: string, ...calls: [string, Record<string, unknown>][]): Reply => ({
  text,
  toolCalls: calls.map(([name, input], index) => ({ id: `${Math.random()}-${index}`, name, input })),
  usage: { inputTokens: 90, outputTokens: 10, costUsd: 0.01 },
});

/** The name of the shape that a conversation is about. Undefined for the request for ideas. */
export const shapeIn = (request: Request) => {
  const first = request.messages[0];
  return first?.role === "user" ? /under the name "(.+?)"/.exec(first.text)?.[1] : undefined;
};

/** Gives ideas when asked for them. Each agent reads, writes a model of its own, checks it finely and keeps it. */
export function maker(
  change: (name: string, step: number, request: Request) => Promise<Reply> | Reply | undefined = () => undefined,
) {
  const requests: Request[] = [];
  const model: Model = {
    name: "stand-in",
    async generate(request) {
      requests.push(request);
      const name = shapeIn(request);
      if (name === undefined) return reply(JSON.stringify({ ideas: IDEAS }));
      const step = request.messages.filter((it) => it.role === "assistant").length;
      const other = await change(name, step, request);
      if (other) return other;
      if (step === 0) return reply("Let me look.", ["read_project", {}]);
      if (step === 1) {
        const read = request.messages.findLast((it) => it.role === "tool")?.text ?? "";
        const replaces = /Its revision is (\w+)/.exec(read)?.[1];
        const code = `// ${name}\n`;
        return reply("", ["write_model", replaces ? { code, replaces } : { code, file: "Part.cs" }]);
      }
      if (step === 2) return reply("", ["check", { voxelSizeMm: 0.25 }]);
      return reply("", ["keep_concept", { name: "Whatever the agent says", idea: `${name}, as made` }]);
    },
  };
  return { model, requests };
}
