import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import type { RequirementResult } from "@patina/protocol";
import { type Annotate, exportPath, exportVersion, type Format, factsOf } from "./export.ts";
import { shareCorners, shortest } from "./three-mf.ts";
import { ProjectVersions, type RunBuild } from "./versions.ts";
import { PatinaError } from "./worker.ts";

let folder: string;
let project: ProjectVersions;
const at = (path: string) => join(folder, path);
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "patina-test-"));
  project = new ProjectVersions(folder);
  await mkdir(at("model"));
  await mkdir(at("out"));
  await writeFile(at("model/Part.cs"), "// a box\n");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

/** A box from (-10, 0, 0.1) of 30 × 20 × 5 mm, whose volume is 3000 mm³. */
const SIZE = [30, 20, 5] as const;
const START = [-10, 0, 0.1] as const;
function box(): Buffer<ArrayBuffer> {
  const faces = [
    [0, 2, 3, 0, 3, 1], // Seen from outside, every face runs anticlockwise.
    [4, 5, 7, 4, 7, 6],
    [0, 1, 5, 0, 5, 4],
    [2, 6, 7, 2, 7, 3],
    [0, 4, 6, 0, 6, 2],
    [1, 3, 7, 1, 7, 5],
  ].flat();
  const bytes = Buffer.alloc(84 + (faces.length / 3) * 50);
  bytes.writeUInt32LE(faces.length / 3, 80);
  faces.forEach((corner, index) => {
    const start = 84 + Math.floor(index / 3) * 50 + 12 + (index % 3) * 12;
    for (const axis of [0, 1, 2] as const)
      bytes.writeFloatLE(START[axis] + (corner & (1 << axis) ? SIZE[axis] : 0), start + axis * 4);
  });
  return bytes;
}

const REQUIREMENTS = `material: pla-fdm
requirements:
  - { check: min_wall, min: 2, unit: mm, region: load_face }
  - { check: single_body }
not_covered:
  - The holes are 24 mm apart
`;
const HOSTILE = '\u001b[2J</metadata>‮\u0000<x> & "quotes" 日本';

/** Fails the first requirement, with an explanation that a model has written into. */
const build: RunBuild = async ({ outputFolder, voxelSizeMm, requirements }) => {
  const [stlPath, vdbPath] = [join(outputFolder, "part.stl"), join(outputFolder, "part.vdb")];
  await writeFile(stlPath, box());
  await writeFile(vdbPath, "voxels");
  const corner = { x: 0, y: 0, z: 0 };
  return {
    result: {
      volumeMm3: 3000,
      bounds: { min: corner, max: corner },
      voxelSizeMm,
      parameters: [],
      vdbPath,
      stlPath,
      timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
      regions: [],
      checks: (requirements?.list ?? []).map(
        (requirement, index): RequirementResult => ({
          requirement,
          outcome: index ? "pass" : "fail",
          values: [],
          unit: "",
          explanation: index ? "One solid piece." : `Too thin at ${HOSTILE}`,
          method: "",
          voxelSizeMm,
        }),
      ),
      log: "",
    },
    versions: { protocolVersion: 1, workerVersion: "0.0.1", dotnetVersion: "10.0.0", picogkVersion: "2.4.1" },
  };
};

async function saved(requirements = REQUIREMENTS) {
  await writeFile(at("requirements.yaml"), requirements);
  return project.save({ voxelSizeMm: 0.25, note: "✓ Passed, says the note" }, build);
}

const never: Annotate = async () => {
  throw new Error("Not needed");
};
const run = async (
  format: Format,
  name: string,
  write = never,
  signal = new AbortController().signal,
  platform: NodeJS.Platform = "linux",
) => exportVersion(project, await project.read(1), { format, path: at(name), platform }, signal, write);

const readBytes = (path: string) => Buffer.from(new Uint8Array(readFileSync(path)));

/** Reads a ZIP file from the list at its end, as other programs do, and checks each size and place. */
function unzip(bytes: Buffer<ArrayBuffer>): Map<string, string> {
  const end = bytes.length - 22;
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50);
  const files = new Map<string, string>();
  let position = bytes.readUInt32LE(end + 16);
  for (let left = bytes.readUInt16LE(end + 10); left > 0; left--) {
    expect(bytes.readUInt32LE(position)).toBe(0x02014b50);
    const [crc, packed, size, length] = [
      bytes.readUInt32LE(position + 16),
      bytes.readUInt32LE(position + 20),
      bytes.readUInt32LE(position + 24),
      bytes.readUInt16LE(position + 28),
    ];
    const name = bytes.toString("utf8", position + 46, position + 46 + length);
    const start = bytes.readUInt32LE(position + 42);
    // The file's own header says the same as the list.
    expect(bytes.subarray(start + 4, start + 30)).toEqual(bytes.subarray(position + 6, position + 32));
    const data = inflateRawSync(bytes.subarray(start + 30 + length, start + 30 + length + packed));
    expect([data.length, Bun.hash.crc32(data)]).toEqual([size, crc]);
    files.set(name, data.toString("utf8"));
    position += 46 + length;
  }
  expect(position).toBe(end);
  return files;
}

const numbers = (text: string, tag: string, names: string[]) =>
  [...text.matchAll(new RegExp(`<${tag} ([^>]*)/>`, "g"))].map(([, attributes = ""]) =>
    names.map((name) => Number(new RegExp(`${name}="([^"]*)"`).exec(attributes)?.[1])),
  );

test("a 3MF has the part at its real size, with its unit", async () => {
  await saved();
  expect(await run("3mf", "out/part.3mf")).toBeUndefined();

  const files = unzip(readBytes(at("out/part.3mf")));
  expect([...files.keys()]).toEqual(["[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"]);
  const model = files.get("3D/3dmodel.model") ?? "";
  expect(model).toContain('unit="millimeter"');
  const corners = numbers(model, "vertex", ["x", "y", "z"]) as [number, number, number][];
  const triangles = numbers(model, "triangle", ["v1", "v2", "v3"]) as [number, number, number][];
  expect([corners.length, triangles.length]).toEqual([8, 12]);
  for (const axis of [0, 1, 2] as const) {
    const values = corners.map((it) => it[axis]);
    expect(Math.min(...values)).toBeCloseTo(START[axis], 5);
    expect(Math.max(...values) - Math.min(...values)).toBeCloseTo(SIZE[axis], 5);
  }
  // Six times the volume between each triangle and the origin. It is positive only if they all face outwards.
  const volume = triangles.reduce((sum, triangle) => {
    const [a, b, c] = triangle.map((it) => corners[it]) as [number, number, number][];
    if (!a || !b || !c) throw new Error("A triangle names a corner that isn't there.");
    const cross = [b[1] * c[2] - b[2] * c[1], b[2] * c[0] - b[0] * c[2], b[0] * c[1] - b[1] * c[0]] as const;
    return sum + (a[0] * cross[0] + a[1] * cross[1] + a[2] * cross[2]) / 6;
  }, 0);
  expect(volume).toBeCloseTo(3000, 2);
});

test("a 3MF says which version it is and what failed, and nothing in a name can change that", async () => {
  await saved();
  await run("3mf", "out/part.3mf");

  const model = unzip(readBytes(at("out/part.3mf"))).get("3D/3dmodel.model") ?? "";
  const found = Object.fromEntries(
    [...model.matchAll(/<metadata name="([^"]*)">([^<]*)<\/metadata>/g)].map(([, name, text]) => [name, text]),
  ) as Record<string, string>;
  expect(Object.keys(found)).toHaveLength(model.match(/<metadata/g)?.length ?? 0);
  expect(found.Title).toBe("Part, version 1");
  expect(found.Description).toStartWith("Not passed. ");
  expect(found["patina:version"]).toBe("1");
  expect(found["patina:verdict"]).toStartWith("Not passed. ");
  expect(found["patina:voxel_size_mm"]).toBe("0.25");
  expect(found["patina:results"]).toContain("✕ Fail          min_wall: at least 2 mm, in load_face\n");
  expect(found["patina:results"]).toContain("&lt;/metadata&gt;�");
  expect(found["patina:results"]).toContain("✓ Pass          single_body");
  expect(found["patina:not_covered"]).toContain("The holes are 24 mm apart");
  expect(model.replaceAll("\n", "")).not.toMatch(/\p{C}/u);
  expect(model).not.toContain("says the note"); // Anyone can write that, so it could look like a result.
});

test("a verdict that someone edited can't make a file that no program reads", async () => {
  await saved();
  const version = await project.read(1);
  version.results.verdict = { passed: false, reason: "No.\u001b\u0000" };
  await exportVersion(
    project,
    version,
    { format: "3mf", path: at("out/part.3mf") },
    new AbortController().signal,
    never,
  );
  const model = unzip(readBytes(at("out/part.3mf"))).get("3D/3dmodel.model") ?? "";
  expect(model.replaceAll("\n", "")).not.toMatch(/\p{C}/u);
});

test("the same version always gives the same 3MF", async () => {
  await saved();
  await run("3mf", "out/a.3mf");
  await run("3mf", "out/b.3mf");
  expect(readFileSync(at("out/a.3mf"))).toEqual(readFileSync(at("out/b.3mf")));
});

test("a version without requirements never looks as if it passed", async () => {
  await rm(at("requirements.yaml"), { force: true });
  await project.save({ voxelSizeMm: 0.25 }, build);
  const facts = Object.fromEntries(factsOf(await project.read(1)));
  expect(facts.verdict).toStartWith("Not passed. There are no requirements");
  expect(facts.results).toContain("nothing was checked");
  expect(facts.not_covered).toBeUndefined();
  // As for one that was saved before Patina decided this.
  const version = await project.read(1);
  delete version.results.verdict;
  expect(Object.fromEntries(factsOf(version)).verdict).toStartWith("Not passed. ");
});

test("an STL is the very file that was checked, and Patina says what it leaves out", async () => {
  await saved();
  expect(await run("stl", "out/part.stl")).toContain("no room for its unit, the version or the results");
  expect(readBytes(at("out/part.stl"))).toEqual(box());
});

test("a VDB gets the same facts, from a checked copy of the voxels", async () => {
  await saved();
  const write: Annotate = async (params) => {
    expect(readFileSync(params.vdbPath, "utf8")).toBe("voxels");
    expect(params.vdbPath).not.toStartWith(folder);
    expect(params.voxelSizeMm).toBe(0.25);
    expect(params.notes.patina_version).toBe("1");
    expect(params.notes.patina_verdict).toStartWith("Not passed. ");
    const vdbPath = join(params.outputFolder, "part.vdb");
    await writeFile(vdbPath, "voxels with notes");
    return { vdbPath };
  };
  expect(await run("vdb", "out/part.vdb", write)).toBeUndefined();
  expect(readFileSync(at("out/part.vdb"), "utf8")).toBe("voxels with notes");
});

test("without a sandbox, a VDB is a plain copy, and Patina says so", async () => {
  await saved();
  const refuse =
    (kind: "sandbox_unavailable" | "invalid_output"): Annotate =>
    async () => {
      throw new PatinaError({ message: "No.", data: { kind } });
    };
  expect(await run("vdb", "out/part.vdb", refuse("sandbox_unavailable"), undefined, "linux")).toContain(
    "not from Patina",
  );
  expect(readFileSync(at("out/part.vdb"), "utf8")).toBe("voxels");
  // macOS and Windows have one, so there it needs repair.
  const refused = refuse("sandbox_unavailable");
  await expect(run("vdb", "out/other.vdb", refused, undefined, "darwin")).rejects.toThrow("No.");
  await expect(run("vdb", "out/other.vdb", refused, undefined, "win32")).rejects.toThrow("No.");
  // Any other problem is a problem.
  await expect(run("vdb", "out/other.vdb", refuse("invalid_output"))).rejects.toThrow("No.");
  expect(readdirSync(at("out"))).toEqual(["part.vdb"]);
});

test.each([
  ["3mf", "part.stl"],
  ["stl", "part.stl"],
  ["vdb", "part.vdb"],
] as const)(
  "a %s is never made from a file that changed or is missing, and a rebuild puts it back",
  async (format, file) => {
    await saved();
    const write: Annotate = async ({ vdbPath }) => ({ vdbPath });
    const path = join(project.pathOf(1), file);
    await writeFile(
      path,
      format === "vdb" ? "voxelz" : Buffer.concat([box().subarray(0, 100), box().subarray(100).fill(1)]),
    );
    await expect(run(format, `out/a.${format}`, write)).rejects.toThrow(/damaged\. Run "patina rebuild 1"/);
    await rm(path);
    await expect(run(format, `out/a.${format}`, write)).rejects.toThrow(/missing\. Run "patina rebuild 1"/);
    expect(readdirSync(at("out"))).toEqual([]);

    expect(await project.rebuild(1, build)).toEqual({
      differences: [],
      replaced: [format === "vdb" ? "voxels" : "surface"],
    });
    await run(format, `out/a.${format}`, write);
    expect(existsSync(at(`out/a.${format}`))).toBe(true);
  },
);

test("a cancelled export leaves an earlier file alone", async () => {
  await saved();
  await writeFile(at("out/part.3mf"), "earlier");
  const cancelled = new AbortController();
  cancelled.abort();
  await expect(run("3mf", "out/part.3mf", never, cancelled.signal)).rejects.toThrow("cancelled");
  expect(readdirSync(at("out"))).toEqual(["part.3mf"]);
  expect(readFileSync(at("out/part.3mf"), "utf8")).toBe("earlier");
});

test("the path has to fit the format, and stay out of the saved versions", async () => {
  const version = await saved();
  const path = (format: Format, out?: string) => exportPath(project, version, format, out);
  expect(path("3mf")).toBe(join(process.cwd(), "Part-v1.3mf"));
  expect(path("stl", at("out/Any.STL"))).toBe(at("out/Any.STL"));
  expect(() => path("3mf", at("out/part.stl"))).toThrow("must end in .3mf");
  expect(() => path("3mf", at("nowhere/part.3mf"))).toThrow("There is no folder");
  expect(() => path("vdb", at("versions/0001/part.vdb"))).toThrow("can't be inside");
  if (process.platform === "win32") return; // Making a link needs special rights there.
  await symlink(at("versions/0001"), at("link"));
  expect(() => path("vdb", at("link/part.vdb"))).toThrow("can't be inside");
});

test("each number is as short as it can be, and still exact", () => {
  for (const value of [0, 0.1, -10, 1 / 3, 123456.789, 1e-7, 16777216, 0.30000001192092896]) {
    const single = Math.fround(value);
    expect(Math.fround(Number(shortest(single)))).toBe(single);
  }
  expect(shortest(Math.fround(0.1))).toBe("0.1");
});

test("corners at one place are shared, whatever their number, and flat triangles are left out", () => {
  // 300 separate triangles make the table grow. The last two have corners that meet, one of them at -0.
  const separate = Array.from({ length: 2700 }, (_, index) => index);
  const positions = Float32Array.from([...separate, 0, 1, 2, 3, 4, 5, 0, 1, 2, -0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const { corners, indices } = shareCorners({ positions, triangles: 302 });
  expect(corners.length).toBe(2700);
  expect(indices.length).toBe(301 * 3);
  expect([...indices.slice(-3)]).toEqual([0, 1, 2]);
  expect([...corners]).toEqual(separate);
});
