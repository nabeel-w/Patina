/** A React key for each item from what it shows, numbered when two show the same, so a row keeps its key as others come and go. */
export function keysOf<T>(items: readonly T[], text: (item: T) => string): string[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = text(item);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count ? `${base}#${count}` : base;
  });
}
