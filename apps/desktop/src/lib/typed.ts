/**
 * A number as a person types it, with a point or a comma before the decimals. NaN when it isn't one, or when it could
 * mean two: "1,000" is a thousand to some and one to others, and a limit must never be a thousand times off.
 */
export function typedNumber(text: string): number {
  const it = text.trim();
  // Number("") is 0, which would turn an empty field into a value.
  if (it === "" || /^[+-]?[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(it)) return Number.NaN;
  return Number(it.replace(",", "."));
}
