// What the panels and the approval screen show. The core reads the project and decides every word of it. The app only
// draws it, and passes on what the person typed.

/** Which colour a label gets. The label itself always says the same in words, with an icon. */
export type Mark = "pass" | "fail" | "doubt" | "none";
export type Row = { mark: Mark; label: string; text: string; detail?: string };

export type ProjectView = {
  /** How many changes to the requirements wait for the person. */
  waiting: number;
  notes: { mark: Mark; text: string }[];
  requirements: Row[];
  /** Newest first. */
  versions: Row[];
};

export type Choice = "approve" | "reject" | "skip";
export type Decided = { message: string; failed: boolean; approved: boolean };

/** One change for the person to decide on. */
export type ReviewStep = {
  title: string;
  /** What to show, wrapped and marked for a width, and the answers that are allowed. None if it can't be decided here. */
  look(): Promise<{ text: (columns: number) => string; choices: Choice[] }>;
  decide(choice: Choice): Promise<Decided>;
};

export type Review = { steps: ReviewStep[]; afterApproval: string } | { problem: string };
