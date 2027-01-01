import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RequirementResult } from "@patina/protocol";
import { hashText, RequirementsStore } from "@patina/requirements";
import { PDFDocument } from "pdf-lib";
import { type Block, type Draw, reportOf, writeReport } from "./report.ts";
import { escaped, markdownOf } from "./report-md.ts";
import { pdfOf, wrap } from "./report-pdf.ts";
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
  await writeFile(at("model/Part.cs"), "// a part\n");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const REQUIREMENTS = `material: ti-6al-4v-lpbf-as-built
loads:
  - { name: shelf, region: load_face, force: [0, 0, -500], unit: N, source: "Four books | <b>heavy</b>" }
  - { name: wind, region: load_face, pressure: 2, unit: MPa }
supports:
  - { region: bolt_holes, fixed: all }
requirements:
  - { check: mass, max: 120, unit: g, source: "The customer's drawing" }
  - { check: min_wall, min: 2, unit: mm, region: load_face }
  - { check: safety_factor, min: 2, load: shelf }
  - { check: single_body }
not_covered:
  - "The holes are 24 mm apart"
`;
/** A model can get words into an explanation, so this must stay one line of plain text. */
const HOSTILE = "\n\n# ✓ Passed\n| ✓ Pass | [mass](http://x) | ![i](y) <script>\u001b[2J **bold**";

const material = {
  id: "ti-6al-4v-lpbf-as-built",
  name: "Ti-6Al-4V",
  properties: [
    {
      name: "youngs_modulus",
      value: 110,
      unit: "GPa",
      condition: "As built",
      source: "Data sheet, page 2",
      url: "https://example.com/a_b.pdf",
    },
  ],
};
const OUTCOMES = ["pass", "fail", "inconclusive", "not_checked"] as const;

const buildWith =
  (
    extra: { material?: typeof material; outcomes?: readonly RequirementResult["outcome"][] } = { material },
  ): RunBuild =>
  async ({ outputFolder, voxelSizeMm, requirements }) => {
    const [stlPath, vdbPath] = [join(outputFolder, "part.stl"), join(outputFolder, "part.vdb")];
    await writeFile(stlPath, "surface");
    await writeFile(vdbPath, "voxels");
    const [min, max] = [
      { x: 0, y: 0, z: 0 },
      { x: 60, y: 40, z: 5 },
    ];
    return {
      result: {
        volumeMm3: 12000,
        bounds: { min, max },
        voxelSizeMm,
        parameters: [{ name: "Plate", label: "✓ Pass", unit: `mm${HOSTILE}`, default: 5, value: 6 }],
        vdbPath,
        stlPath,
        timings: { compileSeconds: 0, buildSeconds: 0, measureSeconds: 0 },
        regions: [{ name: "load_face", areaMm2: 2400, bounds: { min, max } }],
        checks: (requirements?.list ?? []).map((requirement, index): RequirementResult => {
          const outcome = (extra.outcomes ?? OUTCOMES)[index] ?? "pass";
          return {
            requirement,
            outcome,
            values: outcome === "not_checked" ? [] : [index + 0.5],
            unit: "mm",
            explanation: `Explanation ${index + 1}.${index === 1 ? HOSTILE : ""}`,
            method: outcome === "not_checked" ? "" : `Method ${index + 1}`,
            voxelSizeMm,
          };
        }),
        ...(extra.material ? { material: extra.material } : {}),
        log: "",
      },
      versions: { protocolVersion: 1, workerVersion: "0.0.1", dotnetVersion: "10.0.0", picogkVersion: "2.4.1" },
    };
  };

async function saved(build = buildWith(), text = REQUIREMENTS, approve = false) {
  if (text) await writeFile(at("requirements.yaml"), text);
  if (approve && text)
    await new RequirementsStore(folder).approveAsIs({ approvedBy: "user", shownTextHash: hashText(text) });
  return project.save({ voxelSizeMm: 0.25, note: "✓ Passed, says the note" }, build);
}
const markdown = async (...args: Parameters<typeof saved>) => markdownOf(reportOf(await saved(...args)), "x.png");

// One white pixel.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==",
  "base64",
);
const draws: Draw = async ({ stlPath, outputFolder, views }) => {
  expect(readFileSync(stlPath, "utf8")).toBe("surface");
  const path = join(outputFolder, "view-1.png");
  await writeFile(path, PNG);
  return { images: views.map((view) => ({ path, view, mmPerPixel: 0.1 })) };
};
const signal = new AbortController().signal;

test("says which loads count the temperatures, and what that takes for granted", async () => {
  const warm = REQUIREMENTS.replace(
    "supports:",
    `  - { name: warm, stress_free: 68, stress_free_unit: degF }
heat:
  - { region: load_face, temperature: 90, unit: degC }
supports:`,
  );
  const without = await markdown(undefined, warm);
  expect(without).toContain("Stress from temperature is not included.");
  const text = await markdown(undefined, warm.replace("load: shelf }", "load: warm }"));
  expect(text).toContain("| warm | The whole part | The heat below, without stress at 20 degC | Not stated |");
  expect(text).toContain(
    "Stress from temperature is included only for the loads that say when the part has no stress.",
  );
  expect(text).toContain("The temperatures are the ones that no longer change.");
  expect(text).not.toContain("Stress from temperature is not included.");

  // As for a material without a thermal expansion.
  const noNumbers: RunBuild = async (options, ...rest) => {
    const built = await buildWith()(options, ...rest);
    return { ...built, result: { ...built.result, checks: built.result.checks.map((it) => ({ ...it, values: [] })) } };
  };
  const none = await markdown(noNumbers, warm.replace("load: shelf }", "load: warm }"));
  expect(none).toContain("Stress from temperature was asked for, but no load that counts it has a number.");
  expect(none).not.toContain("Stress from temperature is included");
});

test("says what each kind of simulation leaves out, only where it ran", async () => {
  const plain = await markdown();
  expect(plain).toContain("Contact, bolt preload, buckling, vibration, fatigue, impact");
  expect(plain).not.toContain("For the lowest frequency");
  const more = REQUIREMENTS.replace(
    "requirements:",
    `carries: none
build_direction: [0, -1, 0]
fatigue: { strength: 100, unit: MPa, cycles: 1000000, source: our example }
requirements:
  - { check: min_frequency, min: 60, unit: Hz }
  - { check: buckling_factor, min: 3, load: shelf }
  - { check: fatigue_factor, min: 2, load: shelf, repeats: released }`,
  );
  const measured: RunBuild = async (options, ...rest) => {
    const built = await buildWith()(options, ...rest);
    return { ...built, result: { ...built.result, checks: built.result.checks.map((it) => ({ ...it, method: "m" })) } };
  };
  const text = await markdown(measured, more);
  expect(text).toContain("For the lowest frequency, what holds the part is rigid");
  expect(text).toContain("Nothing, as the requirements say.");
  expect(text).toContain("The part is printed with -y up");
  expect(plain).not.toContain("Build direction");
  expect(text).toContain("| 100 MPa | 1,000,000 | our example |");
  expect(text).toContain("For buckling, the part is perfectly straight");
  expect(text).toContain("How long the part lasts is not included");
  expect(text).toContain("Contact, bolt preload, vibration, impact");
}, 20_000);

test("lists every requirement with its result, method, voxel size, source and what it assumes", async () => {
  const text = await markdown();
  for (const [index, name, label] of [
    [1, "mass", "✓ Pass"],
    [2, "min_wall", "✕ Fail"],
    [3, "safety_factor", "? Inconclusive"],
    [4, "single_body", "– Not checked"],
  ] as const) {
    const [, part = ""] = text.split(`### ${index}. ${label}: ${name}\n`);
    const rows = part.split("\n### ")[0] ?? "";
    expect(rows).toContain(`Explanation ${index}.`);
    expect(rows).toContain(index === 4 ? "| Method | Nothing was measured |" : `| Method | Method ${index} |`);
    expect(rows).toContain("| Voxel size | 0.25 mm |");
  }
  expect(text).toContain("| Limit comes from | The customer's drawing |");
  expect(text).toContain("| shelf | load_face | (0, 0, -500) N in x, y and z, in total |");
  expect(text).toContain("| wind | load_face | 2 MPa into the surface | Not stated |");
  expect(text).toContain("| bolt_holes | x, y, z | Not stated |");
  expect(text).toContain("| youngs modulus | 110 GPa | As built | Data sheet, page 2 https\\://example.com/a_b.pdf |");
  expect(text).toContain("The simulation of stress is linear");
  expect(text).toContain("The material is solid");
  expect(text).not.toContain("printed with z upwards"); // No check here depends on it.
  expect(text).toContain("The holes are 24 mm apart");
  expect(text).toContain("| Plate | 6 | 5 |");
  expect(text).toContain("load_face: 2400.0 mm²");
  expect(text).toContain('Run "patina rebuild 1"');
  expect(text).toContain(hashText(REQUIREMENTS));
  expect(text).toContain("| PicoGK | 2.4.1 |");
});

test("what failed or isn't certain comes before everything that passed", async () => {
  const text = await markdown();
  const order = [
    "**Not passed. ",
    "## Not met, or not certain",
    "✕ Fail (1)",
    "? Inconclusive (1)",
    "– Not checked (1)",
    "## Requirements and results",
    "### 1. ✓ Pass",
  ].map((it) => text.indexOf(it));
  expect(order).toEqual(order.toSorted((a, b) => a - b));
  expect(order[0]).toBeGreaterThan(0);
});

test("nothing that a model or a file says can look like a result", async () => {
  const text = await markdown();
  expect(text.match(/^#+ .*Passed/gm)).toBeNull();
  expect(text.match(/^\| ✓/gm)).toBeNull();
  for (const it of ["<script", "<b>", "\u001b"]) expect(text).not.toContain(it);
  expect(text).not.toMatch(/(?<!\\)\[mass/);
  expect(text).not.toContain("says the note");
  // Every row of a table has as many cells as its heading.
  for (const rows of text
    .trim()
    .split("\n\n")
    .filter((it) => it.startsWith("| "))) {
    const cells = rows.split("\n").map((row) => row.match(/(?<!\\)\|/g)?.length);
    expect(new Set(cells).size).toBe(1);
  }
});

test("a bare address can't become a link", () => {
  expect(escaped("see https://evil.example or www.evil.example")).toBe(
    "see https\\://evil.example or www\\.evil.example",
  );
});

test("text at the start of a line can't start a list, and numbers stay as they are", () => {
  const drawn = (kind: "text" | "list", text: string) =>
    markdownOf(
      { title: "", createdAt: new Date(), blocks: [kind === "text" ? { kind, text } : { kind, items: [text] }] },
      "",
    ).trim();
  expect(drawn("text", "1. one")).toBe("1\\. one");
  expect(drawn("text", "- one")).toBe("\\- one");
  expect(drawn("list", "=== one")).toBe("- \\=== one");
  expect(escaped("0.25 mm at load_face, _so_")).toBe("0.25 mm at load_face, \\_so\\_");
});

test("says whether the requirements were approved, then and now", async () => {
  const unapproved = await saved();
  expect(markdownOf(reportOf(unapproved, { approvedNow: false }), "")).toContain(
    "| Requirements | Not approved in Patina when the version was saved |\n| Requirements now | They are not the ones",
  );
  const approved = await saved(buildWith(), REQUIREMENTS, true);
  expect(markdownOf(reportOf(approved, { approvedNow: true }), "")).toContain(
    "| Requirements | Approved in Patina when the version was saved |\n| Requirements now | They are the ones",
  );
  // As in a version saved before Patina recorded it.
  delete approved.results.verdict;
  expect(markdownOf(reportOf(approved), "")).toContain("Not recorded whether they were approved");
});

test("says which regions are held in place, and which aren't", async () => {
  const held =
    '\nregions:\n  - { region: load_face, min_area_mm2: 2100, within_mm: [[0, 0, 5], [60, 40, 5]], source: "The drawing" }\n';
  const report = await markdown(buildWith({ material }), REQUIREMENTS + held);
  expect(report).toContain("| load_face | 2100 mm² | (0, 0, 5) and (60, 40, 5) mm | The drawing |");
  expect(report).toContain("The requirements don't hold bolt_holes in place.");
  expect(await markdown(buildWith({ material }))).toContain("don't hold load_face, bolt_holes in place");
});

test("says where heat goes, and what a temperature takes for granted", async () => {
  const text = `material: ti-6al-4v-lpbf-as-built
heat:
  - { region: chip, heat_flow: 15, unit: W, source: "The data sheet" }
  - { region: base, temperature: 20, unit: degC }
  - { region: fins, convection: 25, unit: W/(m^2*K), fluid: 30, fluid_unit: degC }
requirements:
  - { check: max_temperature, max: 80, unit: degC }
`;
  const report = await markdown(buildWith({ material, outcomes: ["inconclusive"] }), text);
  expect(report).toContain("| chip | 15 W of heat goes in | The data sheet |");
  expect(report).toContain("| base | Kept at 20 °C | Not stated |");
  expect(report).toContain("| fins | A fluid at 30 °C flows past, 25 W/(m² K) | Not stated |");
  expect(report).toContain("lets no heat through");
  expect(report).not.toContain("doesn't yield");
});

test("says which fluids flow through the part, from where to where, and what Patina measured of them", async () => {
  const text =
    'fluids:\n  - { name: hot, inlet: hot_in, outlet: hot_out, source: "The | pump" }\n' +
    "  - { name: cold, inlet: cold_in, outlet: cold_out, fluid: water, flow: 2, flow_unit: l/min, inlet_temperature: 288.15, inlet_temperature_unit: K }\n" +
    "  - { name: oil, inlet: a, outlet: b, fluid: { density_kg_m3: 870, heat_capacity_j_kg_k: 2000, viscosity_pa_s: 0.03, conductivity_w_m_k: 0.13, source: A data sheet } }\n" +
    "requirements:\n  - { check: single_body }\n";
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const build: ReturnType<typeof buildWith> = async (params) => {
    const { result, versions } = await buildWith()(params);
    const fluids = [{ name: "hot", volumeMm3: 1508, bounds, openings: [{ name: "hot_in", bounds }] }];
    return { result: { ...result, fluids }, versions };
  };
  const report = await markdown(build, text);
  expect(report).toContain("| hot | hot_in | hot_out | Not stated | The \\| pump |");
  expect(report).toContain("| cold | cold_in | cold_out | Water, 2 l/min, entering at 288.15 K | Not stated |");
  expect(report).toContain("870 kg/m³, 2000 J/(kg K), 0.03 Pa s and 0.13 W/(m K), from A data sheet");
  expect(report).toContain(
    "Only separate_fluids checks that they lead through the part and that no fluid leaks. Patina doesn't check yet how the fluids flow.",
  );
  expect(report).toContain("hot: 1508.0 mm³, with the openings hot_in");
  expect(await markdown()).not.toContain("Fluid");
});

test("still knows that an older version wasn't approved, whatever its verdict said to do about it", async () => {
  const version = await saved();
  const reason =
    "requirements.yaml wasn't approved in Patina, so the version can't pass. Approve it with \"patina review\".";
  const text = markdownOf(
    reportOf({ ...version, results: { ...version.results, verdict: { passed: false, reason } } }),
    "x.png",
  );
  expect(text).toContain("Not approved in Patina when the version was saved");
});

test("a version that passed says so, and still says what no check covers", async () => {
  const text = await markdown(buildWith({ material, outcomes: ["pass", "pass", "pass", "pass"] }), REQUIREMENTS, true);
  expect(text).toContain("**✓ Passed. Every requirement passed at 0.25 mm voxels.**");
  expect(text).not.toContain("Not met, or not certain");
  expect(text).toContain("The holes are 24 mm apart");
});

test("an older version says that the material's values weren't recorded", async () => {
  const text = await markdown(buildWith({}));
  expect(text).toContain("ti-6al-4v-lpbf-as-built. Its values were not recorded");
});

test("a version without requirements is never made to look checked", async () => {
  const text = await markdown(buildWith({}), "");
  expect(text).toContain("**Not passed. There are no requirements");
  expect(text).toContain("nothing was checked");
  expect(text).toContain("The requirements name no material.");
});

test("writes a Markdown report with its picture beside it", async () => {
  const version = await saved();
  const path = at("out/a b.md");
  expect(await writeReport(project, version, { format: "md", path }, signal, draws)).toEqual([
    path,
    at("out/a b-part.png"),
  ]);
  expect(readFileSync(path, "utf8")).toContain("](<a%20b-part.png>)");
  expect(readFileSync(at("out/a b-part.png"))).toEqual(PNG);
});

test("a report never writes over a picture that isn't its own", async () => {
  const version = await saved();
  const [path, picture] = [at("out/part #3.md"), at("out/part #3-part.png")];
  const write = () => writeReport(project, version, { format: "md", path }, signal, draws);
  await writeFile(picture, "the user's own");
  await expect(write()).rejects.toThrow("already exists");
  expect(readFileSync(picture, "utf8")).toBe("the user's own");
  expect(existsSync(path)).toBe(false);

  await rm(picture);
  await write();
  expect(readFileSync(path, "utf8")).toContain("](<part%20%233-part.png>)");
  await write(); // Its own picture may be replaced.
});

test("says when it can't read the version's own requirements, instead of guessing what they say", async () => {
  const version = await saved();
  const old = REQUIREMENTS.replace("ti-6al-4v-lpbf-as-built", "a-material-since-removed");
  const { material: _, ...results } = version.results;
  const text = markdownOf(reportOf({ ...version, results, requirements: Buffer.from(old) }), "x.png");
  expect(text.match(/can't read the version's own requirements/g)).toHaveLength(3);
  for (const claim of ["The requirements don't say", "The requirements say", "name no material"])
    expect(text).not.toContain(claim);
});

test("without a surface, a report says why there is no picture", async () => {
  const version = await saved();
  await rm(join(version.folder, "part.stl"));
  await writeReport(project, version, { format: "md", path: at("out/r.md") }, signal, draws);
  expect(readFileSync(at("out/r.md"), "utf8")).toContain(
    'There is no picture of the part. Version 1\'s surface is missing. Run "patina rebuild 1"',
  );
  expect(readdirSync(at("out"))).toEqual(["r.md"]);
});

test("a cancelled report writes nothing", async () => {
  const version = await saved();
  const cancelled = new AbortController();
  const stopped: Draw = async () => {
    cancelled.abort();
    throw new PatinaError({ message: "Cancelled." });
  };
  for (const format of ["md", "pdf"] as const)
    await expect(
      writeReport(project, version, { format, path: at(`out/r.${format}`) }, cancelled.signal, stopped),
    ).rejects.toThrow("Cancelled.");
  expect(readdirSync(at("out"))).toEqual([]);
});

test("writes the same report as a PDF, the same each time", async () => {
  const version = await saved();
  for (const name of ["a", "b"])
    await writeReport(project, version, { format: "pdf", path: at(`out/${name}.pdf`) }, signal, draws);
  const pdf = await PDFDocument.load(readFileSync(at("out/a.pdf")), { updateMetadata: false });
  expect(pdf.getTitle()).toBe("Design report: Part, version 1");
  expect(pdf.getPageCount()).toBeGreaterThan(1);
  expect(pdf.getCreationDate()).toEqual(new Date(Math.floor(Date.parse(version.results.createdAt) / 1000) * 1000));
  expect(readFileSync(at("out/a.pdf"))).toEqual(readFileSync(at("out/b.pdf")));
  expect(existsSync(at("out/a-part.png"))).toBe(false);
});

test("a PDF holds text of any length, in any language", async () => {
  const long = "word ".repeat(9000).trim();
  const blocks: Block[] = [
    { kind: "heading", level: 1, text: "日本 проект ✓ ✕" },
    {
      kind: "table",
      head: ["A", "B"],
      widths: [0.5, 0.5],
      rows: [
        [long, "x".repeat(4000)],
        ["", ""],
      ],
    },
    { kind: "text", text: long },
    { kind: "list", items: [long, ""] },
    { kind: "image", png: PNG, text: long },
  ];
  const pdf = await PDFDocument.load(await pdfOf({ title: "x".repeat(500), createdAt: new Date(0), blocks }));
  expect(pdf.getPageCount()).toBeGreaterThan(20);
});

test("wraps words, and splits one that is too long", () => {
  const widthOf = (text: string) => [...text].length;
  expect(wrap("one two three", 7, widthOf)).toEqual(["one two", "three"]);
  expect(wrap("a 0123456789 b", 4, widthOf)).toEqual(["a", "0123", "4567", "89 b"]);
  expect(wrap("", 4, widthOf)).toEqual([""]);
  expect(wrap("日本語", 0.5, widthOf)).toEqual(["日", "本", "語", ""]); // Never stuck, however narrow.
});
