// The model's Markdown, as the person reads it in the Agent column.
import { describe, expect, test } from "bun:test";
import { TextAttributes } from "@opentui/core";
import { markdown, plainText } from "./markdown.ts";
import { themeFor } from "./theme.ts";

const theme = themeFor("full");
const draw = (text: string) => markdown(text, theme);
const shown = (text: string) => plainText(draw(text));
const chunkOf = (text: string, part: string) => draw(text).chunks.find((it) => it.text.includes(part));

describe("Markdown in a reply", () => {
  test("drops the marks of bold, italics and code, and keeps their meaning", () => {
    const text = "**Max stress** is *about* 125 MPa, ~~130~~, in `Rib()`.";
    expect(shown(text)).toBe("Max stress is about 125 MPa, 130, in Rib().");
    expect((chunkOf(text, "Max stress")?.attributes ?? 0) & TextAttributes.BOLD).toBeTruthy();
    expect((chunkOf(text, "about")?.attributes ?? 0) & TextAttributes.ITALIC).toBeTruthy();
    expect((chunkOf(text, "130")?.attributes ?? 0) & TextAttributes.STRIKETHROUGH).toBeTruthy();
    expect(chunkOf(text, "Rib()")?.fg).toEqual(theme.highlight);
  });

  test("draws headings, lists, tasks and quotes", () => {
    expect(
      shown("# Plan\n\n1. Ribs\n2. Fillets\n   - inner\n   - outer\n\n- [x] built\n- [ ] checked\n\n> one\n> two"),
    ).toBe("Plan\n\n1. Ribs\n2. Fillets\n   • inner\n   • outer\n\n[x] built\n[ ] checked\n\n▎ one\n▎ two");
    expect(chunkOf("## Plan", "Plan")?.attributes).toBe(TextAttributes.BOLD);
  });

  test("lines up a table's columns", () => {
    expect(shown("| Check | Value |\n| --- | --- |\n| Mass | 24.7 g |\n| Min wall | 1.8 mm |")).toBe(
      "Check     Value\n────────  ──────\nMass      24.7 g\nMin wall  1.8 mm",
    );
  });

  test("highlights C# in a code block, and keeps its lines and indentation", () => {
    const text = '```csharp\n// The rib\nvar rib = new Box(10, 2.5f);\nstring name = "rib";\n```';
    expect(shown(text)).toBe('csharp\n  // The rib\n  var rib = new Box(10, 2.5f);\n  string name = "rib";');
    expect(chunkOf(text, "// The rib")?.attributes).toBe(TextAttributes.ITALIC);
    expect(chunkOf(text, "var")?.fg).toEqual(theme.accent);
    expect(chunkOf(text, '"rib"')?.fg).toEqual(theme.highlight);
    expect(chunkOf(text, "Box")?.fg).toEqual(theme.text);
  });

  test("shows a link's address as text, which can't be opened", () => {
    const styled = draw("See [the guide](https://example.com/guide) and https://example.com/a.");
    expect(plainText(styled)).toBe("See the guide (https://example.com/guide) and https://example.com/a.");
    for (const piece of styled.chunks) expect(piece.link).toBeUndefined();
    expect(shown("![a bracket](https://example.com/b.png)")).toBe("[image: a bracket] (https://example.com/b.png)");
  });

  test("never uses the colours of a result", () => {
    const text =
      '# ✓ Pass\n\n**✕ Fail** `? Inconclusive` *Patina*\n\n> quote\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```cs\nif (x) return "y"; // z\n```';
    for (const piece of draw(text).chunks)
      for (const colour of [theme.pass, theme.fail, theme.warning]) expect(piece.fg).not.toEqual(colour);
  });

  test("draws a reply cut off part way, such as inside a code block", () => {
    expect(shown("Here:\n\n```csharp\nvar a = 1;\nvar b")).toBe("Here:\n\ncsharp\n  var a = 1;\n  var b");
    expect(shown("| a | b |\n| --- |")).toContain("| a | b |");
    expect(shown("**half")).toBe("**half");
  });

  test("shows HTML and entities as they were written", () => {
    expect(shown("<b>bold</b> &amp; 5 < 6 &lt; 7")).toBe("<b>bold</b> &amp; 5 < 6 &lt; 7");
  });

  test("draws Markdown inside a table's cells, and lines the columns up by what is shown", () => {
    const text = "| Check | Value |\n| --- | --- |\n| **Mass** | 24 g |\n| Wall | `1.8` mm |";
    expect(shown(text)).toBe("Check  Value\n─────  ──────\nMass   24 g\nWall   1.8 mm");
    expect((chunkOf(text, "Mass")?.attributes ?? 0) & TextAttributes.BOLD).toBeTruthy();
  });
});
