// The limits of a requirements file as numbers in a form (#235). Only the numbers that the person changed are replaced
// in the text, so its comments, its order and its layout stay. The result is a proposal like any other.
import { isMap, isScalar, isSeq, parseDocument, type Scalar } from "yaml";
import { type ParseOptions, parseRequirements, type Repeats } from "./parse.ts";

export interface LimitField {
  field: "min" | "max" | "count";
  /** 0, 1 or 2 for x, y or z, when the limit has one number for each. */
  axis?: number;
  /** As written in the file, in its own unit. */
  value: number;
}

export interface EditableLimit {
  /** Its place in the file's list, counting from 0. */
  index: number;
  check: string;
  /** As written. Empty for a plain number. */
  unit: string;
  load?: string;
  repeats?: Repeats;
  region?: string;
  from?: string;
  along?: "x" | "y" | "z";
  fluid?: string;
  fields: LimitField[];
}

export interface LimitEdit {
  index: number;
  field: LimitField["field"];
  axis?: number;
  value: number;
}

const FIELDS = ["count", "min", "max"] as const;

/** The number in the text for one field, or undefined if there is none there. */
function numberAt(text: string) {
  const list = parseDocument(text).get("requirements", true);
  return (index: number, field: LimitField["field"], axis?: number): (Scalar & { value: number }) | undefined => {
    const item = isSeq(list) ? list.items[index] : undefined;
    const limit = isMap(item) ? item.get(field, true) : undefined;
    const node = axis === undefined ? limit : isSeq(limit) ? limit.items[axis] : undefined;
    return isScalar(node) && typeof node.value === "number" ? (node as Scalar & { value: number }) : undefined;
  };
}

/** Every limit that is a number in the file. Undefined if the file has a mistake, which only the whole file can show. */
export function limitsOf(text: string, options: ParseOptions = {}): EditableLimit[] | undefined {
  const parsed = parseRequirements(text, options);
  if (!parsed.ok) return undefined;
  const find = numberAt(text);
  return parsed.value.requirements.flatMap((it, index): EditableLimit[] => {
    const fields = FIELDS.flatMap((field): LimitField[] => {
      const whole = find(index, field);
      if (whole) return [{ field, value: whole.value }];
      return [0, 1, 2].flatMap((axis) => {
        const one = find(index, field, axis);
        return one ? [{ field, axis, value: one.value }] : [];
      });
    });
    if (!fields.length) return [];
    return [
      {
        index,
        check: it.check,
        unit: (it.max ?? it.min)?.unit ?? "",
        ...(it.load ? { load: it.load } : {}),
        ...(it.repeats ? { repeats: it.repeats } : {}),
        ...(it.region ? { region: it.region } : {}),
        ...(it.from ? { from: it.from } : {}),
        ...(it.along ? { along: it.along } : {}),
        ...(it.fluid ? { fluid: it.fluid } : {}),
        fields,
      },
    ];
  });
}

/** The same text with these numbers in it. Undefined if one of them has no place there. */
export function withLimits(text: string, edits: readonly LimitEdit[]): string | undefined {
  const find = numberAt(text);
  const places: { from: number; to: number; value: number }[] = [];
  for (const { index, field, axis, value } of edits) {
    const range = find(index, field, axis)?.range;
    if (!range || !Number.isFinite(value)) return undefined;
    places.push({ from: range[0], to: range[1], value });
  }
  // From the end, so that an earlier number's place doesn't move.
  let edited = text;
  for (const { from, to, value } of places.sort((a, b) => b.from - a.from))
    edited = `${edited.slice(0, from)}${value}${edited.slice(to)}`;
  return edited;
}
