// Finds words in the site's pages. It runs in the visitor's browser, so nothing that somebody looks for leaves their
// computer, and it imports nothing. build.ts turns it into plain JavaScript. assets/find.js draws what it finds.

/** A page, or the questions on the first page. */
export type Place = { path: string; name: string; group: string; icon: string; tone: string };
/** A heading and the text below it, up to the next heading. */
export type Section = { place: number; id: string; heading: string; text: string };
export type Library = { places: Place[]; sections: Section[] };
/** What each word that was looked for stands for in the documents, as stems. */
export type Words = string[][];
export type Hit = { section: Section; score: number };
export type Found = {
  hits: Hit[];
  words: Words;
  /** No place has all of the words, so these have some of them. */
  partly: boolean;
  /** Words that no document has, with the nearest one that a document does have. */
  corrected: [string, string][];
};

type Entry = { section: Section; counts: Map<string, number>; length: number; plain: string; heading: string };
export type Index = {
  library: Library;
  entries: Entry[];
  /** In how many sections each stem is. */
  spread: Map<string, number>;
  /** How each stem is written out, to compare a misspelt word with. */
  written: Map<string, Set<string>>;
  average: number;
};

const TOKEN = /\d+(?:\.\d+)+|[\p{L}\p{N}]+(?:['’]\p{L}+)*/gu;
/** Left out when a question has other words too. */
const COMMON = new Set(
  "a an and are as at be by can do does for from how i in is it my of on or that the this to what when which why with you".split(
    " ",
  ),
);
/** What people call something that the documents have another word for. */
const ALSO: Record<string, string[]> = {
  cfd: ["flow"],
  fea: ["simulation"],
  fem: ["simulation"],
  hx: ["exchanger"],
  llm: ["model", "agent"],
  modal: ["vibration", "frequency"],
  osx: ["macos"],
  price: ["free"],
  weight: ["mass"],
};
const HEADING = 6;
const NAME = 3;

/** So that "printed", "prints" and "printing" are one word. It is rough, but the same on both sides. */
export function stem(word: string): string {
  const plain = word
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’]\p{L}+$/u, "");
  if (/\d/.test(plain)) return plain;
  for (const [ending, least] of [
    [/ies$/, 3],
    [/(?:ations?|ating|ated|ates?)$/, 4],
    [/(?:ings?|ed)$/, 4],
    [/(?:(?<=s|x|ch|sh)es|(?<![siu])s)$/, 3],
  ] as const) {
    const short = plain.replace(ending, "");
    if (short !== plain && short.length >= least)
      return short.replace(/e$/, "") + (ending.source === "ies$" ? "y" : "");
  }
  return plain.length > 3 ? plain.replace(/e$/, "") : plain;
}

/** Each word with its place in the text. */
export const tokens = (text: string) =>
  [...text.matchAll(TOKEN)].map((it) => ({ stem: stem(it[0]), from: it.index, to: it.index + it[0].length }));
const stems = (text: string) => tokens(text).map((it) => it.stem);

export function prepare(library: Library): Index {
  const spread = new Map<string, number>();
  const written = new Map<string, Set<string>>();
  for (const { heading, text } of library.sections)
    for (const word of `${heading} ${text}`.toLowerCase().match(TOKEN) ?? []) {
      const short = stem(word);
      written.set(short, (written.get(short) ?? new Set()).add(word));
    }
  const entries = library.sections.map((section) => {
    const counts = new Map<string, number>();
    const add = (words: string[], weight: number) => {
      for (const word of words) counts.set(word, (counts.get(word) ?? 0) + weight);
    };
    const [text, heading] = [stems(section.text), stems(section.heading)];
    add(text, 1);
    add(heading, HEADING);
    add(stems(library.places[section.place]?.name ?? ""), NAME);
    for (const word of counts.keys()) spread.set(word, (spread.get(word) ?? 0) + 1);
    return { section, counts, length: text.length, plain: ` ${text.join(" ")} `, heading: ` ${heading.join(" ")} ` };
  });
  const average = entries.reduce((sum, it) => sum + it.length, 0) / Math.max(1, entries.length);
  return { library, entries, spread, written, average };
}

/** How many letters have to change, be added, be left out or trade places. Stops counting above `most`. */
export function apart(one: string, other: string, most: number): number {
  if (Math.abs(one.length - other.length) > most) return most + 1;
  let before: number[] = [];
  let last = Array.from({ length: other.length + 1 }, (_, it) => it);
  for (let i = 1; i <= one.length; i++) {
    const row = [i];
    for (let j = 1; j <= other.length; j++) {
      const same = one[i - 1] === other[j - 1];
      let cost = Math.min(
        (last[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (last[j - 1] as number) + (same ? 0 : 1),
      );
      if (i > 1 && j > 1 && one[i - 1] === other[j - 2] && one[i - 2] === other[j - 1])
        cost = Math.min(cost, (before[j - 2] as number) + 1);
      row.push(cost);
    }
    if (Math.min(...row) > most) return most + 1;
    before = last;
    last = row;
  }
  return last[other.length] as number;
}

/** The words of the documents that one typed word stands for, and how well each fits. */
function meanings(index: Index, typed: string): { fits: Map<string, number>; instead?: string } {
  const plain = typed.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  const wanted = stem(typed);
  const fits = new Map<string, number>();
  for (const word of index.spread.keys()) {
    if (word === wanted) fits.set(word, 1);
    // While somebody is still typing. One letter would fit nearly everything.
    else if (plain.length > 1 && (word.startsWith(wanted) || word.startsWith(plain)))
      fits.set(word, 0.35 + (0.4 * plain.length) / Math.max(word.length, plain.length));
  }
  for (const other of ALSO[plain] ?? []) if (index.spread.has(stem(other))) fits.set(stem(other), 0.6);
  if (fits.size > 0 || wanted.length < 4 || /\d/.test(wanted)) return { fits };
  const most = plain.length < 8 ? 1 : 2;
  let nearest: { word: string; off: number; often: number } | undefined;
  for (const [word, often] of index.spread) {
    const off = Math.min(...[...(index.written.get(word) ?? [])].map((it) => apart(plain, it, most)));
    if (off > most) continue;
    if (!nearest || off < nearest.off || (off === nearest.off && often > nearest.often)) nearest = { word, off, often };
  }
  if (nearest) fits.set(nearest.word, 0.5);
  return { fits, instead: nearest?.word };
}

/** The places that fit, best first. With `place`, only those on one page. */
export function search(index: Index, query: string, place?: number): Found {
  const typed = query.match(TOKEN) ?? [];
  const useful = typed.filter((it) => !COMMON.has(it.toLowerCase()));
  const asked = [...new Set(useful.length > 0 ? useful : typed)];
  const meant = asked.map((it) => ({ word: it, ...meanings(index, it) }));
  const corrected = meant.flatMap((it) => (it.instead ? [[it.word, it.instead] as [string, string]] : []));
  const phrase = ` ${meant.map((it) => it.instead ?? stem(it.word)).join(" ")} `;
  const total = index.entries.length;

  const scored = index.entries
    .filter((it) => place === undefined || it.section.place === place)
    .map((entry) => {
      let score = 0;
      let has = 0;
      for (const { fits } of meant) {
        let best = 0;
        for (const [word, fit] of fits) {
          const count = entry.counts.get(word);
          if (!count) continue;
          const among = index.spread.get(word) as number;
          const rare = Math.log(1 + (total - among + 0.5) / (among + 0.5));
          // BM25: more of a word counts less and less, and a long section has to have it more often.
          const often = (count * 2.2) / (count + 1.2 * (0.3 + (0.7 * entry.length) / index.average));
          best = Math.max(best, fit * rare * often);
        }
        if (best > 0) has++;
        score += best;
      }
      if (entry.heading === phrase) score *= 2.5;
      else if (entry.heading.includes(phrase)) score *= 1.8;
      else if (meant.length > 1 && entry.plain.includes(phrase)) score *= 1.4;
      return { section: entry.section, score, has };
    })
    .filter((it) => it.has > 0);
  const whole = scored.filter((it) => it.has === meant.length);
  const hits = (whole.length > 0 ? whole : scored)
    .sort((a, b) => b.has - a.has || b.score - a.score)
    .map(({ section, score }) => ({ section, score }));
  return {
    hits,
    words: meant.map((it) => [...it.fits.keys()]).filter((it) => it.length > 0),
    partly: hits.length > 0 && whole.length === 0,
    corrected,
  };
}

/** Which of the words a text has, and where. */
export function marks(text: string, words: Words): { from: number; to: number; word: number }[] {
  return tokens(text).flatMap(({ stem, from, to }) => {
    const word = words.findIndex((it) => it.includes(stem));
    return word < 0 ? [] : [{ from, to, word }];
  });
}

/** The part of a text that has most of the words, in pieces that are marked or not. */
export function excerpt(text: string, words: Words, most = 170): { text: string; marked: boolean }[] {
  const all = marks(text, words);
  let [first, richest] = [0, 0];
  for (const [index, it] of all.entries()) {
    const near = all.slice(index).filter((other) => other.to <= it.from + most - 30);
    const rich = new Set(near.map((other) => other.word)).size * 100 + near.length;
    if (rich > richest) [first, richest] = [it.from, rich];
  }
  // A little of what comes before, from the start of a word.
  let from = Math.max(0, first - 40);
  if (from > 0) from = text.indexOf(" ", from) + 1;
  let to = Math.min(text.length, from + most);
  if (to < text.length) to = Math.max(text.lastIndexOf(" ", to), from + 1);
  const pieces = [{ text: from > 0 ? "… " : "", marked: false }];
  let at = from;
  for (const it of all.filter((one) => one.from >= from && one.to <= to)) {
    pieces.push({ text: text.slice(at, it.from), marked: false }, { text: text.slice(it.from, it.to), marked: true });
    at = it.to;
  }
  pieces.push({ text: text.slice(at, to) + (to < text.length ? " …" : ""), marked: false });
  return pieces.filter((it) => it.text);
}
