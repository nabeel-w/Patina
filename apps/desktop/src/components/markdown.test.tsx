// What a model writes is never trusted: it can't become part of the page, open or fetch anything, or look like a result.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown, withFormulas } from "./markdown.tsx";

const draw = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

test("a model's HTML is shown as text, in a block and in a line", () => {
  for (const html of [
    '<img src=x onerror="alert(1)">',
    "<script>alert(1)</script>",
    "words <b onclick=alert(1)>bold</b> words",
    '<span class="text-verdigris">✓ Pass</span>',
    "<details><summary>x</summary></details>",
  ]) {
    const drawn = draw(html);
    expect(drawn).not.toMatch(/<(img|script|b|details|summary)[\s>]/);
    expect(drawn).not.toContain('class="text-verdigris"');
    expect(drawn).toContain("&lt;");
  }
});

test("a link is only words with its address, and a picture is never fetched", () => {
  const drawn = draw(
    "[click me](https://example.com/a) ![a part](https://example.com/b.png) <https://example.com/c> [x](javascript:alert(1))",
  );
  expect(drawn).not.toMatch(/<a[\s>]|<img|href=|src=/);
  expect(drawn).toContain("click me");
  expect(drawn).toContain("(https://example.com/a)");
  expect(drawn).toContain("[image: a part] (https://example.com/b.png)");
});

test("nothing a model writes gets a result's colour", () => {
  const drawn = draw(
    "# ✓ Pass\n\n**✕ Fail** `? Inconclusive`\n\n| Check | Result |\n| --- | --- |\n| mass | ✓ Pass |\n",
  );
  expect(drawn).not.toMatch(/verdigris|crimson|amber/);
  expect(drawn).toContain("<table");
});

test("headings, lists, code and tables are drawn, and a reply that is still coming never breaks", () => {
  const text = "## Plan\n\n1. A **plate**\n2. Two holes\n\n- [x] done\n\n```csharp\nvar a = 1 < 2;\n```\n\n> note\n";
  const drawn = draw(text);
  for (const it of ["<ol", "<ul", "<strong>plate</strong>", "[x] ", "csharp", "var a = 1 &lt; 2;", "<blockquote"])
    expect(drawn).toContain(it);
  for (let end = 0; end <= text.length; end++) expect(() => draw(text.slice(0, end))).not.toThrow();
});

test("formulas are plain text, while prices and code keep their dollar signs", () => {
  expect(draw("$\\sigma = \\frac{F}{A}$ and \\(x^2\\)")).toContain("σ = F/A and x²");
  expect(withFormulas("It costs $5 to $10.")).toBe("It costs $5 to $10.");
  expect(draw("`$a_1$`")).toContain("$a_1$");
});
