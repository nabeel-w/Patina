// What each check is called in the window, and what it asks and can't tell, in the words of docs/guide.md (#235). A test
// checks that every check has them, and that the guide uses the same names.

export interface PlainCheck {
  /** Such as "Thinnest wall", for `min_wall`. */
  name: string;
  /** The question it answers. */
  asks: string;
  /** What a pass doesn't tell you. */
  misses: string;
}

export const PLAIN_CHECKS: Record<string, PlainCheck> = {
  mass: {
    name: "Mass",
    asks: "How heavy is it? The volume times the material's density.",
    misses: "What your printer really makes. A part filled only partly in the slicer is lighter.",
  },
  size: {
    name: "Size",
    asks: "Does it fit in the space you gave, along x, y and z?",
    misses: "Whether it would fit if you turned it. Patina never turns the part.",
  },
  single_body: {
    name: "Single body",
    asks: "Is it one piece?",
    misses: "Whether two parts of it are joined strongly enough. A thin neck counts as joined.",
  },
  min_wall: {
    name: "Thinnest wall",
    asks: "Is anything thinner than your printer can make?",
    misses: "Anything thinner than the voxels, because it isn't in the part at all.",
  },
  min_gap: {
    name: "Narrowest gap",
    asks: "Is any gap so narrow that it could close up?",
    misses: "Gaps thinner than the voxels.",
  },
  through_holes: {
    name: "Through holes",
    asks: "Are there enough round holes that go right through, of the right size?",
    misses: "Whether they are in the right place, or whether a screw head or a screwdriver fits.",
  },
  distance: {
    name: "Distance",
    asks: "Is one place on the part as far from another as you need, along x, y or z?",
    misses: "Whether the model marked the right places. The result says where they are.",
  },
  overhang_angle: {
    name: "Overhang",
    asks: "Is any underside too flat to print without supports? 90° is an upright wall and 0° a level ceiling.",
    misses: "Whether it warps. A part that you print with supports fails, so leave this check out then.",
  },
  trapped_powder: {
    name: "Trapped powder",
    asks: "Is any space sealed, so that powder stays inside?",
    misses: "Whether an opening is large enough for the powder to come out.",
  },
  separate_fluids: {
    name: "Leaks",
    asks: "Does each fluid stay apart from the others and from the outside, and get from its inlet to its outlet?",
    misses:
      "Pores and cracks in the printed metal, and holes thinner than the voxels. Test the printed part for leaks.",
  },
  min_fluid_wall: {
    name: "Thinnest wall between fluids",
    asks: "Is any wall between two fluids thinner than you want?",
    misses: "The walls to the outside, which the thinnest wall check covers, and whether the printed wall is tight.",
  },
  safety_factor: {
    name: "Safety factor",
    asks: "How far is the part from bending for good? 2 means that it takes twice the load first.",
    misses: "Loads that come again and again, knocks, buckling, and how your own print turned out.",
  },
  max_stress: {
    name: "Highest stress",
    asks: "How hard is the material pulled or pushed at the worst place?",
    misses: "Loads that come again and again, knocks, buckling, and how your own print turned out.",
  },
  deflection: {
    name: "Movement",
    asks: "How far does it move under the load? A shelf that sags 3 mm may be strong enough and still be wrong.",
    misses: "How far it goes on bending over months, as plastic does under a steady load.",
  },
  stiffness: {
    name: "Stiffness",
    asks: "How much force does it take to move it by 1 mm? Higher is stiffer.",
    misses: "Whether it breaks. A stiff part can still be weak.",
  },
  buckling_factor: {
    name: "Buckling",
    asks: "How many times larger can the load get before the part suddenly bends away sideways?",
    misses:
      "Whether it passes. Patina can only show that a part buckles too early. A real part is never perfectly straight, and buckles earlier than this.",
  },
  fatigue_factor: {
    name: "Repeated loads",
    asks: "How far is a load that comes and goes from the fatigue strength that you gave?",
    misses: "Whether it passes, and how long the part lasts. Printed metal varies too much to say that.",
  },
  min_frequency: {
    name: "Lowest frequency",
    asks: "Does the held part shake by itself only well above the speed of your motor?",
    misses: "How much the screws and the wall give, and how far it shakes. Both can matter near a motor's speed.",
  },
  max_temperature: {
    name: "Highest temperature",
    asks: "How hot does it get, once the heat in the file no longer changes it?",
    misses: "Whether it passes. Patina calculates the temperature, but doesn't decide on it yet.",
  },
  pressure_drop: {
    name: "Pressure drop",
    asks: "How much pressure does a fluid lose on its way through?",
    misses: "Whether it passes. The number comes from formulas that haven't been compared with a printed part.",
  },
  heat_transfer: {
    name: "Heat transfer",
    asks: "How much heat goes from the warmer fluid to the colder one?",
    misses: "Whether it passes. The number comes from formulas that haven't been compared with a printed part.",
  },
};

/** A check's name in plain words, or its own name if it has none. */
export const plainName = (check: string): string =>
  Object.hasOwn(PLAIN_CHECKS, check) ? (PLAIN_CHECKS[check]?.name ?? check) : check;

/** A line about a change with the check's plain name in place of the one in the file, wherever the line names it. */
export const withPlainName = (line: string): string =>
  line.replace(/^(Requirement (?:added|removed): )?([a-z_]+)/, (whole, before: string | undefined, check: string) =>
    Object.hasOwn(PLAIN_CHECKS, check) ? `${before ?? ""}${plainName(check)}` : whole,
  );
