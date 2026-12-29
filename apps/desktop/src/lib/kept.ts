// Small things the window remembers in its own storage, such as how wide a column is. Never a result, a key or a word
// that the person wrote: only what makes the window look as it did.

export function kept<T>(key: string, fits: (value: unknown) => value is T): T | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(`patina.${key}`) ?? "null");
    return fits(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function keep(key: string, value: unknown) {
  try {
    localStorage.setItem(`patina.${key}`, JSON.stringify(value));
  } catch {
    // Without storage, the window starts as new each time.
  }
}
