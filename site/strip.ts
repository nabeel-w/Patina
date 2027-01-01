// The puzzle on the first page: a strip held at one end, judged by beam theory as Patina judges a part. It runs in the
// visitor's browser, so it imports nothing. build.ts turns it into plain JavaScript.

export type Outcome = "pass" | "fail" | "inconclusive";
export type Material = { name: string; densityGPerCm3: number; stiffnessGpa: number; yieldMpa: number };
export type Level = {
  title: string;
  story: string;
  lengthMm: number;
  forceN: number;
  /** The widest and thickest strip that fits, and what the sliders start at. */
  most: { width: number; thick: number };
  start: { width: number; thick: number };
  limits: { massG: number; moveMm: number; safety: number };
  hint: string;
  /** What to say when it passes, or when somebody is right that it can't. */
  done: string;
  solvable: boolean;
};

export const LEAST = { width: 5, thick: 1 };
export const STEP = { width: 1, thick: 0.5 };

export const levels: Level[] = [
  {
    title: "A peg for a bag",
    story: "60 mm out from the wall, with 30 N at the end. That is a bag of about 3 kg.",
    lengthMm: 60,
    forceN: 30,
    most: { width: 30, thick: 10 },
    start: { width: 20, thick: 2.5 },
    limits: { massG: 15, moveMm: 0.3, safety: 2 },
    hint: "Too bendy? Try thickness before width.",
    done: "That holds. Solid metal, and no agent needed.",
    solvable: true,
  },
  {
    title: "A longer arm, and lighter",
    story: "Twice as long, with 20 N at the end. You may use only 20 g.",
    lengthMm: 120,
    forceN: 20,
    most: { width: 30, thick: 10 },
    start: { width: 20, thick: 3 },
    limits: { massG: 20, moveMm: 0.5, safety: 2 },
    hint: "Twice the thickness bends an eighth as much. Twice the width only half.",
    done: "Narrow and tall. That is why beams stand on their edge.",
    solvable: true,
  },
  {
    title: "A slot that is only 6 mm high",
    story: "120 mm out, with 100 N at the end. The strip can be at most 30 mm wide and 6 mm thick.",
    lengthMm: 120,
    forceN: 100,
    most: { width: 30, thick: 6 },
    start: { width: 20, thick: 4 },
    limits: { massG: 80, moveMm: 1, safety: 2 },
    hint: "What does the largest strip that fits do?",
    done: "Right! Even the largest strip that fits bends too far. Three problems in Patina's benchmark are like this, and the right result there is no solution.",
    solvable: false,
  },
];

/** A limit has to be met, or missed, with this much to spare. The same as in Patina's simulated checks. */
const TO_SPARE = 1.1;
const judged = (share: number): Outcome =>
  share * TO_SPARE <= 1 ? "pass" : share >= TO_SPARE ? "fail" : "inconclusive";

/** Beam theory for a straight strip with a force at its free end: mm, N and MPa. */
export function judge(level: Level, material: Material, width: number, thick: number) {
  const { lengthMm, forceN, limits } = level;
  const massG = (material.densityGPerCm3 / 1000) * width * thick * lengthMm;
  const moveMm = (4 * forceN * lengthMm ** 3) / (material.stiffnessGpa * 1000 * width * thick ** 3);
  const safety = (material.yieldMpa * width * thick ** 2) / (6 * forceN * lengthMm);
  const outcomes = {
    // Measured, not simulated, so it needs nothing to spare.
    mass: (massG <= limits.massG ? "pass" : "fail") as Outcome,
    move: judged(moveMm / limits.moveMm),
    safety: judged(limits.safety / safety),
  };
  return { massG, moveMm, safety, outcomes, passed: Object.values(outcomes).every((it) => it === "pass") };
}
