// What the panels and the approval screen show. The core reads the project and decides every word of it. The app only
// draws it, and passes on what the person typed.

/** Which colour a label gets. The label itself always says the same in words, with an icon. */
export type Mark = "pass" | "fail" | "doubt" | "none";
/** How a result was found: its method, voxel size and where its limit came from (#54). */
export type ResultFacts = { method: string; voxelSizeMm: number; source?: string };

/** A place on the part that a result is about, in mm, for the desktop app's viewer (#52). */
export type ResultPlace = { atMm: [number, number, number]; radiusMm: number };

/**
 * `version` is set on a row of the versions, so that the person can open it. `facts` is set on a requirement's row that
 * has a result. The terminal app doesn't show them yet. The desktop app does.
 */
export type Row = {
  mark: Mark;
  label: string;
  text: string;
  detail?: string;
  version?: number;
  facts?: ResultFacts;
  places?: ResultPlace[];
};

/** One saved version, in the core's words: its results and what changed from the one before (#177). */
export type VersionDetail = { title: string; text: string };

export type ProjectView = {
  /** How many changes to the requirements wait for the person. */
  waiting: number;
  notes: { mark: Mark; text: string }[];
  requirements: Row[];
  /** Newest first. */
  versions: Row[];
};

/** Approving is done only in the desktop window (decision 35), so a terminal can't offer it. */
export type Choice = "reject" | "skip";
export type Decided = { message: string; failed: boolean; approved: boolean };

/** One change for the person to decide on. */
export type ReviewStep = {
  title: string;
  /** What to show, wrapped and marked for a width, and the answers that are allowed. None if it can't be decided here. */
  look(): Promise<{ text: (columns: number) => string; choices: Choice[] }>;
  decide(choice: Choice): Promise<Decided>;
};

export type Review = { steps: ReviewStep[]; afterApproval: string } | { problem: string };
