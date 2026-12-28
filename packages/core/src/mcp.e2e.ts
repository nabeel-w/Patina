// Starts the real "patina mcp" and its real worker, so it needs "bun run build" first. See "test" in scripts/dev.ts.
// estimate and render run no model code, so they work on every system. Building needs the sandbox, so the
// example bracket is only built where there is one.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CallToolResult, Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { hashText, RequirementsStore } from "@patina/requirements";
import { readProject } from "./project-view.ts";
import { hasSandbox } from "./sandbox.ts";

const root = join(import.meta.dir, "../../..");
let folder: string;
let client: Client;

/** A 20 × 10 × 5 mm box as a binary STL, written by hand so that no build is needed. */
function box(): Buffer {
  const [x, y, z] = [20, 10, 5];
  const p = (i: number) => [i & 1 ? x : 0, i & 2 ? y : 0, i & 4 ? z : 0];
  // Two triangles for each face, wound so that normals point outwards.
  const faces = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ];
  const triangles = faces.flatMap(([a, b, c, d]) => [
    [a, b, c],
    [a, c, d],
  ]) as number[][];
  const data = Buffer.alloc(84 + triangles.length * 50);
  data.writeUInt32LE(triangles.length, 80);
  triangles.forEach((corners, index) => {
    const offset = 84 + index * 50 + 12;
    corners.forEach((corner, n) => {
      for (const [axis, value] of p(corner).entries()) data.writeFloatLE(value, offset + n * 12 + axis * 4);
    });
  });
  return data;
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-mcp-e2e-"));
  await mkdir(join(folder, "model"));
  await copyFile(join(root, "examples/bracket/model/Bracket.cs"), join(folder, "model", "Bracket.cs"));
  await mkdir(join(folder, ".patina"));
  await writeFile(join(folder, ".patina", "last-build.stl"), box());
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dir, "cli.ts"), "mcp", "--project", folder],
    stderr: "pipe",
  });
  client = new Client({ name: "e2e", version: "1" });
  await client.connect(transport);
});

afterAll(async () => {
  await client.close();
  await rm(folder, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}) {
  return (await client.callTool({ name, arguments: args }, { timeout: 120_000 })) as CallToolResult;
}
const text = (result: CallToolResult) => result.content.map((it) => (it.type === "text" ? it.text : "")).join("\n");

test("estimate runs a real formula and gets the known answer", async () => {
  // σ = F / A = 1000 N / 80 mm² = 12.5 MPa.
  const result = await call("estimate", {
    formula: "AxialStress",
    inputs: { forceN: 1000, areaMm2: 80, widthMm: 10, distanceMm: 30 },
  });
  expect(result.isError).toBeFalsy();
  expect(text(result)).toStartWith("Axial stress: σ = F / A = 12.5 MPa");
}, 60_000);

test("estimate lists the formulas and refuses one that doesn't exist", async () => {
  expect(text(await call("estimate"))).toContain("- CantileverDeflection:");
  const refused = await call("estimate", { formula: "Teleport" });
  expect(refused.isError).toBe(true);
  expect(text(refused)).toContain('There is no formula called "Teleport"');
}, 60_000);

test("render draws the part from the latest build as PNG images", async () => {
  const result = await call("render", { views: ["front", "isometric"], section: { axis: "y", positionMm: 5 } });
  expect(result.isError).toBeFalsy();
  const images = result.content.filter((it) => it.type === "image");
  expect(images).toHaveLength(2);
  for (const image of images) {
    if (image.type !== "image") continue;
    expect([...Buffer.from(image.data, "base64").subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  }
  expect(text(result)).toContain("cut across y at 5 mm");
}, 60_000);

test.if(hasSandbox())(
  "build, render and check the example bracket",
  async () => {
    const built = await call("build");
    expect(text(built)).toContain("Built Bracket.cs");
    const drawn = await call("render");
    expect(drawn.content.filter((it) => it.type === "image")).toHaveLength(1);
    // As the user would approve it in the desktop app.
    const requirements = "requirements:\n  - { check: size, max: [70, 50, 70], unit: mm }\n";
    await writeFile(join(folder, "requirements.yaml"), requirements);
    await new RequirementsStore(folder).approveAsIs({ approvedBy: "user", shownTextHash: hashText(requirements) });
    const checked = await call("check");
    expect(text(checked)).toContain("This is about the part built with 0.5 mm voxels");
    expect(text(checked)).toMatch(/✓ Pass\s+size/);
    // What the terminal app shows for this agent's check, from another process.
    const view = await readProject(folder);
    expect(view.requirements[0]).toMatchObject({ mark: "pass", label: "✓ Pass" });
    expect(view.requirements[0]?.text).toMatch(/^size: [\d.]+ × [\d.]+ × [\d.]+ mm, at most 70 × 50 × 70 mm$/);
  },
  240_000,
);
