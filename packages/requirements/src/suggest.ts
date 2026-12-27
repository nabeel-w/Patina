/** Edit distance between two strings: the fewest single-character insertions, deletions or swaps. */
export function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost);
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/**
 * The known names closest to an unknown one. Only the closest are returned, and only close matches, so a wild guess gives an empty list rather than a misleading suggestion.
 */
export function closestNames(name: string, known: Iterable<string>, limit = 3): string[] {
  const wanted = name.toLowerCase();
  return [...known]
    .map((candidate) => {
      const lower = candidate.toLowerCase();
      const distance = lower === wanted ? 0 : editDistance(wanted, lower);
      const contains = lower.includes(wanted) || wanted.includes(lower);
      return { candidate, distance: contains ? Math.min(distance, 1) : distance };
    })
    .filter(({ candidate, distance }) => distance <= Math.max(2, Math.floor(candidate.length / 3)))
    .sort((a, b) => a.distance - b.distance || a.candidate.localeCompare(b.candidate))
    .filter((match, _, all) => match.distance === all[0]?.distance)
    .slice(0, limit)
    .map(({ candidate }) => candidate);
}

/** "Did you mean …?" text for an error's suggested fix, or an empty string if nothing is close. */
export function didYouMean(name: string, known: Iterable<string>): string {
  const names = closestNames(name, known);
  if (names.length === 0) return "";
  return `Did you mean ${names.map((n) => `"${n}"`).join(" or ")}?`;
}
