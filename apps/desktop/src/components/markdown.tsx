// What a model writes, drawn as React elements (decision 44). Its HTML is shown as text and never becomes part of the
// page, a link is only words, a picture is never fetched, and nothing gets a colour that marks a result.
import { Lexer, type Token, type Tokens } from "marked";
import type { ReactNode } from "react";
import { formulaText } from "@/lib/formula.ts";

/** Formulas between dollar signs or \( and \), as plain text. A price such as "$5 to $10" isn't one. */
const FORMULA =
  /\$\$([^$]+)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?=\S)([^$\n]*[\\^_=][^$\n]*?)(?<=\S)\$(?!\d)/g;
export const withFormulas = (text: string) =>
  text.replace(FORMULA, (_, a?: string, b?: string, c?: string, d?: string) => formulaText(a ?? b ?? c ?? d ?? ""));

function inline(tokens: Token[] | undefined): ReactNode[] {
  return (tokens ?? []).map((token, key) => {
    switch (token.type) {
      case "strong":
        // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one reply never change places.
        return <strong key={key}>{inline(token.tokens)}</strong>;
      case "em":
        // biome-ignore lint/suspicious/noArrayIndexKey: as above.
        return <em key={key}>{inline(token.tokens)}</em>;
      case "del":
        // biome-ignore lint/suspicious/noArrayIndexKey: as above.
        return <del key={key}>{inline(token.tokens)}</del>;
      case "codespan":
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above.
          <code key={key} className="rounded-sm bg-slag px-1 font-mono text-xs text-copper">
            {token.text}
          </code>
        );
      case "br":
        // biome-ignore lint/suspicious/noArrayIndexKey: as above.
        return <br key={key} />;
      case "link": {
        // The address is shown, so that the person sees where it leads, and nothing opens it.
        const { href } = token as Tokens.Link;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above.
          <span key={key}>
            {inline(token.tokens)}
            {href && href !== token.text ? <span className="text-ash"> ({href})</span> : null}
          </span>
        );
      }
      case "image": {
        const { href, text } = token as Tokens.Image;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above.
          <span key={key} className="text-ash">
            [image{text ? `: ${text}` : ""}]{href ? ` (${href})` : ""}
          </span>
        );
      }
      case "text":
        // biome-ignore lint/suspicious/noArrayIndexKey: as above.
        return "tokens" in token && token.tokens?.length ? <span key={key}>{inline(token.tokens)}</span> : token.text;
      case "escape":
        return token.text;
      default:
        return token.raw;
    }
  });
}

function blocks(tokens: Token[], tight = false): ReactNode[] {
  return tokens.map((token, key) => {
    switch (token.type) {
      case "space":
      case "def":
      case "checkbox":
        return null;
      case "heading":
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: the blocks of one reply never change places.
          <p key={key} className="mt-1 font-semibold">
            {inline(token.tokens)}
          </p>
        );
      case "code": {
        const { lang, text } = token as Tokens.Code;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above.
          <figure key={key} className="overflow-hidden rounded-md border border-seam bg-soot">
            {lang ? (
              <figcaption className="border-b border-seam px-2 py-0.5 text-xs text-ash">
                {lang.split(/\s/)[0]}
              </figcaption>
            ) : null}
            <pre className="overflow-x-auto p-2 font-mono text-xs">{text}</pre>
          </figure>
        );
      }
      case "blockquote":
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above.
          <blockquote key={key} className="flex flex-col gap-2 border-l-2 border-seam pl-3 text-ash">
            {blocks((token as Tokens.Blockquote).tokens)}
          </blockquote>
        );
      case "list": {
        const { ordered, start, items, loose } = token as Tokens.List;
        const entries = items.map((item, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above.
          <li key={index}>
            {item.task ? (item.checked ? "[x] " : "[ ] ") : null}
            {blocks(item.tokens, !loose)}
          </li>
        ));
        return ordered ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above.
          <ol key={key} start={typeof start === "number" ? start : 1} className="list-decimal space-y-1 pl-5">
            {entries}
          </ol>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above.
          <ul key={key} className="list-disc space-y-1 pl-5">
            {entries}
          </ul>
        );
      }
      case "table": {
        const { header, rows } = token as Tokens.Table;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above.
          <div key={key} className="overflow-x-auto">
            <table className="border-collapse text-left text-xs">
              <thead>
                <tr>
                  {header.map((cell, column) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                    <th key={column} className="border-b border-seam py-1 pr-3 font-semibold">
                      {inline(cell.tokens)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, line) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                  <tr key={line}>
                    {row.map((cell, column) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                      <td key={column} className="border-b border-seam py-1 pr-3 align-top">
                        {inline(cell.tokens)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case "hr":
        // biome-ignore lint/suspicious/noArrayIndexKey: as above.
        return <hr key={key} />;
      case "paragraph":
      case "text": {
        const content = "tokens" in token && token.tokens?.length ? inline(token.tokens) : token.text;
        // biome-ignore lint/suspicious/noArrayIndexKey: as above.
        return tight ? <span key={key}>{content}</span> : <p key={key}>{content}</p>;
      }
      default:
        // HTML and anything unknown, as it was written.
        // biome-ignore lint/suspicious/noArrayIndexKey: as above.
        return <p key={key}>{token.raw.trimEnd()}</p>;
    }
  });
}

export function Markdown({ text }: { text: string }) {
  // Code keeps its dollar signs, so formulas are read only outside it.
  const source = text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((it, index) => (index % 2 ? it : withFormulas(it)))
    .join("");
  let tokens: Token[];
  try {
    tokens = new Lexer({ gfm: true }).lex(source);
  } catch {
    return <p className="whitespace-pre-wrap">{text}</p>;
  }
  return <div className="flex flex-col gap-2 break-words">{blocks(tokens)}</div>;
}
