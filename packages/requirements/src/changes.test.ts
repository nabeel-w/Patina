import { describe, expect, test } from "bun:test";
import {
  approveProposal,
  type Change,
  diffRequirements,
  hashText,
  type Proposal,
  proposeChange,
  rejectProposal,
} from "./changes.ts";
import { formatErrors, parseRequirements, type Requirements } from "./parse.ts";

const approved = `material: alsi10mg-lpbf-as-built
loads:
  - { name: shelf load, region: load_face, force: [0, 0, -500], unit: N }
supports:
  - { region: bolt_holes, fixed: all }
requirements:
  - { check: mass, max: 120, unit: g }
  - { check: safety_factor, min: 2, load: shelf load }
  - { check: min_wall, min: 1.5, unit: mm }
`;

function read(text: string): Requirements {
  const result = parseRequirements(text);
  if (!result.ok) throw new Error(formatErrors(result.errors));
  return result.value;
}

function diff(after: string) {
  return diffRequirements(read(approved), read(after));
}

const now = new Date("2026-12-27T21:00:00Z");

function propose(proposedText: string): Proposal {
  const result = proposeChange({ approvedText: approved, proposedText, proposedBy: "agent", reason: "Too heavy", now });
  if (!result.ok) throw new Error(result.problem);
  return result.proposal;
}

describe("describing changes", () => {
  test("a distance is looser with a lower minimum or a higher maximum", () => {
    const line = (rest: string) =>
      read(`requirements:\n  - { check: distance, region: motor, from: holes, ${rest}, unit: mm }\n`);
    const change = (rest: string) => diffRequirements(line("along: x, min: 75, max: 80"), line(rest));
    expect(change("along: x, min: 40, max: 80")).toMatchObject([
      { description: "distance on motor from holes along x: minimum changed from 75 mm to 40 mm", direction: "looser" },
    ]);
    expect(change("along: x, min: 75, max: 90")[0]?.direction).toBe("looser");
    expect(change("along: x, min: 76, max: 79").map((it) => it.direction)).toEqual(["stricter", "stricter"]);
    // Another direction is another question, so the old one is gone.
    expect(change("along: y, min: 75, max: 80").map((it) => [it.kind, it.direction])).toEqual([
      ["removed", "looser"],
      ["added", "stricter"],
    ]);
  });

  test("comments, formatting and order don't count", () => {
    const reordered = `# rewritten
requirements:
  - check: min_wall
    min: 1.5
    unit: mm
  - { check: safety_factor, load: shelf load, min: 2.0 }
  - { check: mass, max: 120, unit: g }
supports: [{ region: bolt_holes, fixed: [z, y, x] }]
loads:
  - { name: shelf load, region: load_face, force: [0, 0, -500], unit: N }
material: alsi10mg-lpbf-as-built
`;
    expect(diff(reordered)).toEqual([]);
  });

  test("holes: fewer is looser, and one size isn't mistaken for another", () => {
    const line = (count: number, min: number, max: number) =>
      `  - { check: through_holes, count: ${count}, min: ${min}, max: ${max}, unit: mm }\n`;
    const changes = (before: string, after: string) =>
      diffRequirements(read(`requirements:\n${before}`), read(`requirements:\n${after}`)).map((it) => [
        it.direction,
        it.description,
      ]);
    const [small, large] = [line(4, 3.9, 4.3), line(2, 6, 6.4)];
    expect(changes(small + large, large + small)).toEqual([]);
    expect(changes(small + large, line(2, 3.9, 4.3) + large)).toEqual([
      ["looser", "through_holes from 3.9 mm to 4.3 mm: count changed from 4 to 2"],
    ]);
    expect(changes(large, small + line(2, 6, 7))).toEqual([
      ["looser", "through_holes from 6 mm to 6.4 mm: maximum changed from 6.4 mm to 7 mm"],
      ["stricter", "Requirement added: through_holes from 3.9 mm to 4.3 mm, at least 4"],
    ]);
    expect(changes(small + large, large)).toEqual([
      ["looser", "Requirement removed: through_holes from 3.9 mm to 4.3 mm, at least 4"],
    ]);
  });

  test("a loosened limit", () => {
    expect(diff(approved.replace("max: 120, unit: g", "max: 150, unit: g"))).toEqual([
      {
        kind: "changed",
        section: "requirements",
        item: "mass",
        description: "mass: maximum changed from 120 g to 150 g",
        direction: "looser",
      },
    ]);
    expect(diff(approved.replace("min: 2,", "min: 1.5,"))[0]?.direction).toBe("looser");
  });

  test("a tightened limit, in another unit", () => {
    const [change] = diff(approved.replace("min: 1.5, unit: mm", "min: 0.0787, unit: in"));
    expect(change?.description).toBe("min_wall: minimum changed from 1.5 mm to 0.0787 in");
    expect(change?.direction).toBe("stricter"); // 0.0787 in = 1.99898 mm
  });

  test("the same limit in another unit", () => {
    const [change] = diff(approved.replace("max: 120, unit: g", "max: 0.12, unit: kg"));
    expect(change?.description).toBe("mass: maximum changed from 120 g to 0.12 kg (the same limit in another unit)");
    expect(change?.direction).toBeUndefined();
  });

  test("removed and added requirements", () => {
    const changes = diff(
      approved.replace(
        "  - { check: min_wall, min: 1.5, unit: mm }\n",
        "  - { check: overhang_angle, min: 45, unit: deg }\n",
      ),
    );
    expect(changes).toEqual([
      {
        kind: "removed",
        section: "requirements",
        item: "min_wall",
        description: "Requirement removed: min_wall, minimum 1.5 mm",
        direction: "looser",
      },
      {
        kind: "added",
        section: "requirements",
        item: "overhang_angle",
        description:
          "Requirement added: overhang_angle, minimum 45 deg, flat strips up to 0.5 mm wide, bridges up to 2 mm wide",
        direction: "stricter",
      },
    ]);
  });

  test.each([
    ["", ", strip_mm: 1", ["allowed flat strips changed from up to 0.5 mm wide to up to 1 mm wide"], "looser"],
    ["", ", bridge_mm: 1", ["allowed bridges changed from up to 2 mm wide to up to 1 mm wide"], "stricter"],
    [", bridge_mm: 1", "", ["allowed bridges changed from up to 1 mm wide to up to 2 mm wide"], "looser"],
    [
      ", strip_mm: 0",
      "",
      [
        "allowed flat strips changed from not allowed to up to 0.5 mm wide",
        "allowed bridges changed from not allowed to up to 2 mm wide",
      ],
      "looser",
    ],
    ["", ", strip_mm: 0.5, bridge_mm: 2", [], ""], // The defaults, written out.
  ])("wider flat strips are looser: '%s' to '%s'", (before, after, texts, direction) => {
    const file = (widths: string) =>
      `requirements:\n  - { check: overhang_angle, min: 45, unit: deg${widths} }\nnot_covered: []\n`;
    const changes = diffRequirements(read(file(before)), read(file(after)));
    expect(changes.map((it) => it.description)).toEqual(texts.map((text) => `overhang_angle: ${text}`));
    for (const change of changes) expect(change.direction).toBe(direction as Change["direction"]);
  });

  test("a limit added to or removed from a requirement", () => {
    expect(diff(approved.replace("max: 120, unit: g", "min: 50, max: 120, unit: g"))[0]).toMatchObject({
      description: "mass: minimum 50 g added",
      direction: "stricter",
    });
  });

  test("a size reads as a size, and a force keeps the brackets of a direction (#235)", () => {
    const size = "requirements:\n  - { check: size, max: [60, 40, 60], unit: mm }\n";
    const added = diffRequirements(read("requirements:\n  - { check: single_body }\n"), read(size));
    expect(added.map((it) => it.description)).toContain("Requirement added: size, maximum 60 × 40 × 60 mm");
    const [turned] = diff(approved.replace("[0, 0, -500]", "[0, -500, 0]"));
    expect(turned?.description).toContain("[0, 0, -500] N to [0, -500, 0] N");
  });

  test("a size limit loosened in one direction counts as looser", () => {
    const before = "requirements:\n  - { check: size, max: [60, 40, 60], unit: mm }\n";
    const after = "requirements:\n  - { check: size, max: [50, 40, 70], unit: mm }\n";
    expect(diffRequirements(read(before), read(after))[0]?.direction).toBe("looser");
  });

  test("changed loads, supports and material", () => {
    // Directions for these are tested above; this checks the wording.
    const changes = diff(
      approved
        .replace("[0, 0, -500], unit: N", "[0, 0, -0.4], unit: kN")
        .replace("fixed: all", "fixed: [z]")
        .replace("alsi10mg-lpbf-as-built", "ti-6al-4v-lpbf-as-built"),
    );
    expect(changes.map((change) => change.description)).toEqual([
      "Material changed from alsi10mg-lpbf-as-built to ti-6al-4v-lpbf-as-built",
      'Load "shelf load": force changed from [0, 0, -500] N to [0, 0, -0.4] kN',
      'Support on "bolt_holes": changed from fixed in all directions to fixed in z',
    ]);
  });

  test("a load moved to another region is unclear", () => {
    expect(diff(approved.replace("region: load_face", "region: tip"))[0]).toMatchObject({
      description: 'Load "shelf load": region changed from load_face to tip',
      direction: "unclear",
    });
  });

  test("a smaller load is looser, a larger one stricter, and a turned one unclear", () => {
    expect(diff(approved.replace("[0, 0, -500]", "[0, 0, -250]"))[0]?.direction).toBe("looser");
    expect(diff(approved.replace("[0, 0, -500]", "[0, 0, -600]"))[0]?.direction).toBe("stricter");
    expect(diff(approved.replace("[0, 0, -500]", "[0, -500, 0]"))[0]?.direction).toBe("unclear");
    expect(diff(approved.replace("[0, 0, -500], unit: N", "[0, 0, -0.5], unit: kN"))[0]?.direction).toBeUndefined();
  });

  test("removing a load is looser; holding a region in fewer directions is stricter", () => {
    const noLoad = approved
      .replace("  - { name: shelf load, region: load_face, force: [0, 0, -500], unit: N }\n", "")
      .replace("  - { check: safety_factor, min: 2, load: shelf load }\n", "");
    const loadChange = diff(noLoad).find((change) => change.section === "loads");
    expect(loadChange).toMatchObject({ kind: "removed", direction: "looser" });
    expect(diff(approved.replace("fixed: all", "fixed: [z]"))[0]?.direction).toBe("stricter");
  });

  test("a renamed load is a removal and an addition", () => {
    const changes = diff(approved.replaceAll("shelf load", "shelf"));
    expect(changes.map((change) => change.kind)).toEqual(["removed", "added", "removed", "added"]);
  });
});

describe("proposing", () => {
  test("records who, why, when and what it was based on", () => {
    const proposal = propose(approved.replace("max: 120", "max: 100"));
    expect(proposal.proposedBy).toBe("agent");
    expect(proposal.reason).toBe("Too heavy");
    expect(proposal.createdAt).toBe("2026-12-27T21:00:00.000Z");
    expect(proposal.baseHash).toBe(hashText(approved));
    expect(proposal.textHash).toBe(hashText(proposal.text));
    expect(proposal.changes).toHaveLength(1);
    expect(proposal.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("an invalid proposal is refused, with its errors", () => {
    const result = proposeChange({
      approvedText: approved,
      proposedText: approved.replace("check: mass", "check: mas"),
      proposedBy: "agent",
      reason: "typo",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors?.[0]?.fix).toBe('Did you mean "mass"?');
  });

  test("an unchanged file or a missing reason is refused", () => {
    expect(proposeChange({ approvedText: approved, proposedText: approved, proposedBy: "agent", reason: "x" }).ok).toBe(
      false,
    );
    expect(
      proposeChange({ approvedText: approved, proposedText: `${approved}\n`, proposedBy: "agent", reason: " " }).ok,
    ).toBe(false);
  });

  test("a proposal against a broken approved file is refused", () => {
    const result = proposeChange({
      approvedText: "requirements: [",
      proposedText: approved,
      proposedBy: "agent",
      reason: "fix",
    });
    expect(result.ok).toBe(false);
  });

  test("the first requirements can be proposed when there is no file yet", () => {
    const result = proposeChange({
      approvedText: "",
      proposedText: approved,
      proposedBy: "agent",
      reason: "From the request",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.proposal.changes.every((change) => change.kind === "added")).toBe(true);
  });
});

describe("approving", () => {
  test("returns the new text and records the decision", () => {
    const proposal = propose(approved.replace("max: 120", "max: 100"));
    const result = approveProposal({
      approvedText: approved,
      proposal,
      shownTextHash: proposal.textHash,
      approvedBy: "user",
      now: new Date("2026-12-28T09:00:00Z"),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toBe(proposal.text);
    expect(result.record).toEqual({
      decision: "approved",
      proposalId: proposal.id,
      proposedBy: "agent",
      reason: "Too heavy",
      proposedAt: "2026-12-27T21:00:00.000Z",
      decidedBy: "user",
      decidedAt: "2026-12-28T09:00:00.000Z",
      beforeHash: hashText(approved),
      afterHash: hashText(proposal.text),
      changes: [
        {
          kind: "changed",
          section: "requirements",
          item: "mass",
          description: "mass: maximum changed from 120 g to 100 g",
          direction: "stricter",
        },
      ],
    });
  });

  test("refuses when the approved file changed since the proposal", () => {
    const proposal = propose(approved.replace("max: 120", "max: 100"));
    const edited = approved.replace("min: 1.5", "min: 2");
    const result = approveProposal({
      approvedText: edited,
      proposal,
      shownTextHash: proposal.textHash,
      approvedBy: "user",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problem).toContain("changed after this proposal");
  });

  test("refuses a proposal edited after it was shown", () => {
    const proposal = propose(approved.replace("max: 120", "max: 100"));
    // Someone edits the proposal after the user saw it, to slip in a loosened limit.
    const tampered: Proposal = { ...proposal, text: approved.replace("max: 120", "max: 900") };
    const result = approveProposal({
      approvedText: approved,
      proposal: tampered,
      shownTextHash: proposal.textHash,
      approvedBy: "user",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problem).toContain("changed since it was shown");
    // Updating the stored hash too doesn't help, because the user was shown the old one.
    const rehashed: Proposal = { ...tampered, textHash: hashText(tampered.text) };
    expect(
      approveProposal({
        approvedText: approved,
        proposal: rehashed,
        shownTextHash: proposal.textHash,
        approvedBy: "user",
      }).ok,
    ).toBe(false);
  });

  test("refuses a proposal whose listed changes don't match its text", () => {
    const proposal = propose(approved.replace("max: 120", "max: 100"));
    const hidden: Proposal = { ...proposal, changes: [] };
    const result = approveProposal({
      approvedText: approved,
      proposal: hidden,
      shownTextHash: proposal.textHash,
      approvedBy: "user",
    });
    expect(result.ok).toBe(false);
  });

  test("refuses a proposal whose text no longer validates", () => {
    const proposal = propose(approved.replace("max: 120", "max: 100"));
    const broken: Proposal = { ...proposal, text: "requirements: []", textHash: hashText("requirements: []") };
    expect(
      approveProposal({ approvedText: approved, proposal: broken, shownTextHash: broken.textHash, approvedBy: "user" })
        .ok,
    ).toBe(false);
  });

  test("a rejection leaves the file as it was", () => {
    const proposal = propose(approved.replace("max: 120", "max: 100"));
    const record = rejectProposal({ approvedText: approved, proposal, rejectedBy: "user", now });
    expect(record.decision).toBe("rejected");
    expect(record.beforeHash).toBe(record.afterHash);
    // The record works out the changes from the text, not from what was stored.
    const edited = rejectProposal({
      approvedText: approved,
      proposal: { ...proposal, changes: [] },
      rejectedBy: "user",
    });
    expect(edited.changes).toEqual(proposal.changes);
  });
});

test("changes to what no check covers are shown, and taking one out needs a closer look", () => {
  const read = (needs: string) => {
    const result = parseRequirements(`requirements:\n  - { check: single_body }\nnot_covered: ${needs}\n`);
    if (!result.ok) throw new Error(result.errors[0]?.problem);
    return result.value;
  };

  expect(diffRequirements(read("[Two holes, Flat back]"), read("[Flat back, Logo]"))).toEqual([
    {
      kind: "removed",
      section: "not_covered",
      item: "Two holes",
      description: "No longer listed as a need that no check covers: Two holes",
      direction: "unclear",
    },
    {
      kind: "added",
      section: "not_covered",
      item: "Logo",
      description: "Listed as a need that no check covers: Logo",
    },
  ]);
});

test("a claim that the checks cover everything is shown, and so is taking it back", () => {
  const read = (extra: string) => {
    const result = parseRequirements(`requirements:\n  - { check: single_body }\n${extra}`);
    if (!result.ok) throw new Error(result.errors[0]?.problem);
    return result.value;
  };
  const described = (before: string, after: string) =>
    diffRequirements(read(before), read(after)).map((it) => it.description);
  const claim = "Says that the checks cover everything the part needs";

  expect(described("", "not_covered: []\n")).toEqual([claim]);
  expect(described("not_covered: [Two holes]\n", "not_covered: []\n")).toEqual([
    "No longer listed as a need that no check covers: Two holes",
    claim,
  ]);
  expect(described("not_covered: []\n", "")).toEqual([
    "No longer says whether the checks cover everything the part needs",
  ]);
  expect(described("not_covered: []\n", "not_covered: []\n")).toEqual([]);
  expect(described("", "")).toEqual([]);
});

describe("heat changes", () => {
  const file = (heat: string) => `material: alsi10mg-lpbf-as-built
heat:
${heat}
requirements:
  - { check: max_temperature, max: 80, unit: degC }
`;
  const before = [
    "  - { region: heater, heat_flow: 15, unit: W }",
    "  - { region: base, temperature: 25, unit: degC }",
    "  - { region: fins, convection: 25, unit: W/(m^2*K), fluid: 20, fluid_unit: degC }",
  ];
  const changed = (index: number, entry: string) => {
    const lines = [...before];
    lines[index] = entry;
    return diffRequirements(read(file(before.join("\n"))), read(file(lines.join("\n"))));
  };
  const directions = (changes: Change[]) => changes.map((it) => [it.description, it.direction]);

  test("less heat and colder places are looser, and a heat transfer coefficient is unclear", () => {
    expect(directions(changed(0, "  - { region: heater, heat_flow: 10, unit: W }"))).toEqual([
      ['Heat on "heater": heat flow changed from 15 W to 10 W', "looser"],
    ]);
    expect(directions(changed(1, "  - { region: base, temperature: 30, unit: degC }"))).toEqual([
      ['Heat on "base": temperature changed from 25 degC to 30 degC', "stricter"],
    ]);
    expect(
      directions(changed(2, "  - { region: fins, convection: 50, unit: W/(m^2*K), fluid: 30, fluid_unit: degC }")),
    ).toEqual([
      ['Heat on "fins": fluid temperature changed from 20 degC to 30 degC', "stricter"],
      // With a fluid hotter than the part, a higher coefficient brings more heat in.
      ['Heat on "fins": heat transfer coefficient changed from 25 W/(m^2*K) to 50 W/(m^2*K)', "unclear"],
    ]);
  });

  test("the same temperature in another unit has no direction", () => {
    expect(directions(changed(1, "  - { region: base, temperature: 298.15, unit: K }"))).toEqual([
      ['Heat on "base": temperature changed from 25 degC to 298.15 K', undefined],
    ]);
  });

  test("a change of kind, an added or a removed entry is unclear", () => {
    expect(directions(changed(1, "  - { region: base, heat_flow: -5, unit: W }"))).toEqual([
      ['Heat on "base": changed from kept at 25 degC to 5 W of heat taken out', "unclear"],
    ]);
    const fewer = diffRequirements(read(file(before.join("\n"))), read(file(before.slice(1).join("\n"))));
    expect(directions(fewer)).toEqual([['Removed heat on "heater": 15 W of heat going in', "unclear"]]);
    const more = diffRequirements(read(file(before.slice(1).join("\n"))), read(file(before.join("\n"))));
    expect(directions(more)).toEqual([['Added heat on "heater": 15 W of heat going in', "unclear"]]);
  });
});

describe("changes to loads that count the temperatures", () => {
  const file = (load: string, celsius = 90) =>
    `loads:\n  - ${load}\nsupports:\n  - { region: base, fixed: all }\nheat:\n  - { region: hot, temperature: ${celsius}, unit: degC }\nrequirements:\n  - { check: max_stress, max: 90, unit: MPa, load: warm }\n`;
  const push = (newtons: number, rest = "") =>
    `{ name: warm, region: top, force: [0, 0, -${newtons}], unit: N${rest} }`;
  const warm = (celsius: number) => `, stress_free: ${celsius}, stress_free_unit: degC`;
  const alone = "{ name: warm, stress_free: 20, stress_free_unit: degC }";
  const changes = (before: string, after: string) =>
    diffRequirements(read(before), read(after)).map((it) => [it.description, it.direction]);

  test("nobody can say which way they go", () => {
    expect(changes(file(push(5)), file(push(5, warm(20))))).toEqual([
      ['Load "warm": now counts the heat list, without stress at 20 degC', "unclear"],
    ]);
    expect(changes(file(push(5, warm(20))), file(push(5)))).toEqual([
      ['Load "warm": no longer counts what the heat list does', "unclear"],
    ]);
    expect(changes(file(push(5, warm(20))), file(push(5, warm(60))))).toEqual([
      ['Load "warm": temperature without stress changed from 20 degC to 60 degC', "unclear"],
    ]);
    // A smaller force would be looser without the heat, which it may work against.
    expect(changes(file(push(5, warm(20))), file(push(4, warm(20))))[0]?.[1]).toBe("unclear");
    expect(changes(file(alone), file(push(5)))).toEqual([
      [
        'Load "warm": changed from what the heat list does to a part without stress at 20 degC to force [0, 0, -5] N on top',
        "unclear",
      ],
    ]);
  });

  test("a colder place is looser only where nothing counts the stress it causes", () => {
    expect(changes(file(alone), file(alone, 80))[0]?.[1]).toBe("unclear");
    expect(changes(file(push(5)), file(push(5), 80))[0]?.[1]).toBe("looser");
  });

  test("a part that is held less can have less stress, so nobody can say which way a support goes", () => {
    const held = (load: string, ...supports: string[]) =>
      file(load).replace("  - { region: base, fixed: all }", supports.map((it) => `  - ${it}`).join("\n"));
    const [base, end, endAlongX] = [
      "{ region: base, fixed: all }",
      "{ region: end, fixed: all }",
      "{ region: end, fixed: [x] }",
    ];
    const directions = (load: string) =>
      [
        [held(load, base, end), held(load, base)],
        [held(load, base), held(load, base, end)],
        [held(load, base, end), held(load, base, endAlongX)],
      ].map(([before = "", after = ""]) => changes(before, after).map((it) => it[1]));
    expect(directions(alone)).toEqual([["unclear"], ["unclear"], ["unclear"]]);
    expect(directions(push(5))).toEqual([["stricter"], ["looser"], ["stricter"]]);
  });

  test("the same temperature in another unit has no direction", () => {
    const kelvin = "{ name: warm, stress_free: 293.15, stress_free_unit: K }";
    expect(changes(file(alone), file(kelvin))[0]?.[1]).toBeUndefined();
  });
});

describe("fluid changes", () => {
  const file = (...fluids: string[]) => `fluids: [${fluids.join(", ")}]\nrequirements:\n  - { check: single_body }\n`;
  const [hot, cold] = ["{ name: hot, inlet: hot_in, outlet: hot_out }", "{ name: cold, inlet: c1, outlet: c2 }"];
  const described = (before: string, after: string) =>
    diffRequirements(read(before), read(after)).map((it) => [it.section, it.description, it.direction]);

  test("are in words, and nobody can say which way they go", () => {
    expect(described(file(), file(hot))).toEqual([
      ["fluids", 'Added fluid "hot": flows from hot_in to hot_out', "unclear"],
    ]);
    expect(described(file(hot, cold), file(cold))).toEqual([
      ["fluids", 'Removed fluid "hot": flows from hot_in to hot_out', "unclear"],
    ]);
    expect(described(file(hot), file("{ name: hot, inlet: hot_out, outlet: side, source: Ann }"))).toEqual([
      ["fluids", 'Fluid "hot": inlet changed from hot_in to hot_out', "unclear"],
      ["fluids", 'Fluid "hot": outlet changed from hot_out to side', "unclear"],
      ["fluids", 'Fluid "hot": source changed from none to "Ann"', undefined],
    ]);
    expect(described(file(hot, cold), file(cold, hot))).toEqual([]);
  });

  test("a change of what flows, how much or how warm is unclear too (#73)", () => {
    const flowing = (rest: string) => file(`{ name: hot, inlet: hot_in, outlet: hot_out, ${rest} }`);
    const water = "fluid: water, flow: 2, flow_unit: l/min, inlet_temperature: 60, inlet_temperature_unit: degC";
    const own =
      "{ density_kg_m3: 870, heat_capacity_j_kg_k: 2000, viscosity_pa_s: 0.03, conductivity_w_m_k: 0.13, source: A data sheet }";
    expect(described(file(), flowing(water))).toEqual([
      ["fluids", 'Added fluid "hot": flows from hot_in to hot_out: water, 2 l/min, entering at 60 degC', "unclear"],
    ]);
    expect(described(flowing(water), flowing(water.replace("2,", "1.5,").replace("60", "80")))).toEqual([
      ["fluids", 'Fluid "hot": flow changed from 2 l/min to 1.5 l/min', "unclear"],
      ["fluids", 'Fluid "hot": inlet temperature changed from 60 degC to 80 degC', "unclear"],
    ]);
    // The same in another unit is shown, without a direction. A mass isn't the same as a volume.
    expect(described(flowing(water), flowing(water.replace("2, flow_unit: l", "2000, flow_unit: ml")))).toEqual([
      ["fluids", 'Fluid "hot": flow changed from 2 l/min to 2000 ml/min', undefined],
    ]);
    expect(described(flowing(water), flowing(water.replace("l/min", "kg/min")))).toEqual([
      ["fluids", 'Fluid "hot": flow changed from 2 l/min to 2 kg/min', "unclear"],
    ]);
    expect(described(flowing(water), flowing(water.replace("water", own)))).toEqual([
      [
        "fluids",
        'Fluid "hot": what flows changed from water to its own properties: 870 kg/m³, 2000 J/(kg K), 0.03 Pa s and 0.13 W/(m K), from "A data sheet"',
        "unclear",
      ],
    ]);
    // One property can't slip through.
    expect(described(flowing(`fluid: ${own}`), flowing(`fluid: ${own.replace("0.03", "0.02")}`))).toHaveLength(1);
    expect(described(flowing(water), file(hot))).toEqual([
      ["fluids", 'Fluid "hot": what flows changed from water to not stated', "unclear"],
      ["fluids", 'Fluid "hot": flow changed from 2 l/min to not stated', "unclear"],
      ["fluids", 'Fluid "hot": inlet temperature changed from 60 degC to not stated', "unclear"],
    ]);
  });

  test("a lower pressure drop and more heat are stricter, and each fluid has its own (#73)", () => {
    const flowing = (name: string, celsius: number) =>
      `{ name: ${name}, inlet: ${name}1, outlet: ${name}2, fluid: water, flow: 2, flow_unit: l/min, inlet_temperature: ${celsius}, inlet_temperature_unit: degC }`;
    const asking = (hotKpa: number, watts: number) =>
      `fluids:\n  - ${flowing("hot", 60)}\n  - ${flowing("cold", 15)}\nrequirements:\n` +
      `  - { check: pressure_drop, max: ${hotKpa}, unit: kPa, fluid: hot }\n` +
      "  - { check: pressure_drop, max: 3, unit: kPa, fluid: cold }\n" +
      `  - { check: heat_transfer, min: ${watts}, unit: W }\n`;
    expect(described(asking(2, 500), asking(1, 600))).toEqual([
      ["requirements", "pressure_drop of hot: maximum changed from 2 kPa to 1 kPa", "stricter"],
      ["requirements", "heat_transfer: minimum changed from 500 W to 600 W", "stricter"],
    ]);
    expect(described(asking(2, 500), asking(4, 400)).map((it) => it[2])).toEqual(["looser", "looser"]);
  });

  test("need the user's approval like any other", () => {
    const result = proposeChange({
      approvedText: file(hot),
      proposedText: file(cold),
      proposedBy: "agent",
      reason: "r",
    });
    if (!result.ok) throw new Error(result.problem);
    const { proposal } = result;
    const approve = (changes: Change[]) =>
      approveProposal({
        approvedText: file(hot),
        proposal: { ...proposal, changes },
        shownTextHash: proposal.textHash,
        approvedBy: "user",
      });
    expect(approve(proposal.changes)).toMatchObject({ ok: true, record: { changes: proposal.changes } });
    // A proposal that hides that a fluid is gone.
    expect(approve(proposal.changes.filter((it) => it.kind === "added")).ok).toBe(false);
  });
});

describe("changes to what the part carries and what its material takes", () => {
  const file = (rest: string) =>
    `supports: [{ region: holes, fixed: all }]\n${rest}requirements:\n  - { check: min_frequency, min: 60, unit: Hz }\n`;
  const motor = (kg: number, out = 25) =>
    `carries: [{ region: face, mass: ${kg}, unit: kg, offset: [0, 0, ${out}] }]\n`;
  const changed = (before: string, after: string) =>
    diffRequirements(read(file(before)), read(file(after))).map((it) => [it.section, it.description, it.direction]);

  test("a lighter mass is looser, and one that moves is unclear", () => {
    const [lighter] = changed(motor(2), motor(1));
    expect(lighter).toEqual(["carries", expect.stringContaining("from 2 kg to 1 kg"), "looser"]);
    expect(changed(motor(1), motor(2))[0]?.[2]).toBe("stricter");
    expect(changed(motor(1), motor(1, 5))).toEqual([
      ["carries", expect.stringContaining("its middle moved"), "unclear"],
    ]);
    expect(changed(motor(1), motor(1))).toEqual([]);
  });

  test("saying nothing, saying that it is nothing and naming a mass are all different", () => {
    expect(changed("", "carries: none\n")).toEqual([["carries", "Says that the part carries nothing", "unclear"]]);
    expect(changed("carries: none\n", "")).toEqual([["carries", "No longer says what the part carries", "unclear"]]);
    expect(changed("carries: none\n", motor(1)).map((it) => it[2])).toEqual(["stricter"]);
    expect(changed(motor(1), "carries: none\n").map((it) => it[2])).toEqual(["unclear", "looser"]);
    // A mass that is far too small could then pass, so naming one isn't shown as stricter.
    expect(changed("", motor(0.01)).map((it) => it[2])).toEqual(["unclear"]);
    expect(changed(motor(1), "").map((it) => it[2])).toEqual(["unclear", "unclear"]);
  });

  test("a higher fatigue strength is looser, and one for another number of times is unclear", () => {
    const strength = (mpa: number, cycles = 1000000, source = "sheet") =>
      `fatigue: { strength: ${mpa}, unit: MPa, cycles: ${cycles}, source: ${source} }\n`;
    expect(changed(strength(100), strength(200))).toEqual([
      [
        "fatigue",
        'Fatigue strength changed from 100 MPa for 1,000,000 times, from "sheet" to 200 MPa for 1,000,000 times, from "sheet"',
        "looser",
      ],
    ]);
    expect(changed(strength(200), strength(100))[0]?.[2]).toBe("stricter");
    expect(changed(strength(100), strength(200, 1000))[0]?.[2]).toBe("unclear");
    expect(changed(strength(100), strength(100, 1000000, "guess"))).toHaveLength(1);
    expect(changed(strength(100), strength(100))).toEqual([]);
    expect(changed("", strength(100))).toHaveLength(1);
  });

  test("how a load repeats is part of which requirement it is", () => {
    const text = (repeats: string) =>
      `loads: [{ name: a, region: top, force: [0, 0, -1], unit: N }]\nfatigue: { strength: 9, unit: MPa, cycles: 5, source: s }\n${file("").replace("{ check: min_frequency, min: 60, unit: Hz }", `{ check: fatigue_factor, load: a, repeats: ${repeats}, min: 2 }`)}`;
    const found = diffRequirements(read(text("reversed")), read(text("released")));
    expect(found.map((it) => it.kind).sort()).toEqual(["added", "removed"]);
  });
});

test("a build direction that turns the part is unclear, and the same one written differently isn't a turn", () => {
  const read = (direction?: string): Requirements => {
    const text = `${direction ? `build_direction: ${direction}\n` : ""}requirements:\n  - { check: single_body }\n`;
    const result = parseRequirements(text);
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    return result.value;
  };
  const changed = (before?: string, after?: string) =>
    diffRequirements(read(before), read(after)).map((it) => [it.kind, it.description, it.direction]);
  expect(changed(undefined, "[1, 0, 0]")).toEqual([["added", "The part is printed with x up instead of z", "unclear"]]);
  expect(changed("[1, 0, 0]", "[-1, 0, 0]")).toEqual([
    ["changed", "The part is printed with -x up instead of x", "unclear"],
  ]);
  expect(changed("[0, 1, 0]")).toEqual([["removed", "The part is printed with z up instead of y", "unclear"]]);
  expect(changed(undefined, "[0, 0, 2]")).toEqual([
    ["added", "Build direction written as [0, 0, 2], the same direction as before", undefined],
  ]);
  expect(changed("[1, 0, 0]", "[1, 0, 0]")).toEqual([]);
});
