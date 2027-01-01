// The site's icons: Lucide's, as in the desktop app, in one file that every page shares.
// "bun site/icons.ts" writes assets/icons.svg again after a change here. A test compares the two.
import { join } from "node:path";
import { BASE, root, toHtml } from "./paths.ts";

export const ICONS = [
  "activity",
  "app-window",
  "arrow-left",
  "arrow-right",
  "badge-check",
  "book-open",
  "bot",
  "calculator",
  "calendar",
  "chevron-down",
  "chevron-up",
  "circle-exclamation-point",
  "clock",
  "code-xml",
  "cog",
  "cuboid",
  "download",
  "droplets",
  "eye-off",
  "file-sliders",
  "file-text",
  "flask-conical",
  "folder-open",
  "git-pull-request",
  "grid-3x3",
  "rotate-ccw-clock",
  "info",
  "layers",
  "lightbulb",
  "link",
  "list",
  "list-checks",
  "lock",
  "map",
  "menu",
  "messages-square",
  "milestone",
  "palette",
  "plug",
  "printer",
  "puzzle",
  "rocket",
  "ruler",
  "scale",
  "search",
  "shapes",
  "shield",
  "shield-exclamation-point",
  "square-terminal",
  "target",
  "telescope",
  "thermometer",
  "triangle-exclamation-point",
  "trophy",
  "user-check",
  "waves-horizontal",
  "x",
] as const;
export type Icon = (typeof ICONS)[number];

/** Only ever beside a word or in something with a label, so a screen reader skips it. */
export const icon = (name: Icon) =>
  `<svg class="icon" width="20" height="20" aria-hidden="true"><use href="${BASE}/icons.svg#${name}"/></svg>`;

/** The file with every icon, made from the package that the desktop app uses. Its licence asks to be in every copy. */
export async function sprite(): Promise<string> {
  const folder = join(root, "apps/desktop/node_modules/lucide-react");
  const licence = (await Bun.file(join(folder, "LICENSE")).text()).replaceAll("\r\n", "\n").trim();
  const symbols: string[] = [];
  for (const name of ICONS) {
    const { __iconData } = await import(join(folder, `dist/esm/icons/${name}.mjs`));
    const shapes = (__iconData.node as [string, Record<string, string>][]).map(([tag, { key: _, ...attributes }]) => {
      const written = Object.entries(attributes).map(([it, value]) => ` ${it}="${toHtml(String(value))}"`);
      return `<${tag}${written.join("")}/>`;
    });
    symbols.push(`<symbol id="${name}" viewBox="0 0 24 24">${shapes.join("")}</symbol>`);
  }
  // Two dashes would end a comment in XML.
  return `<svg xmlns="http://www.w3.org/2000/svg">\n<!--\nIcons from Lucide (lucide.dev).\n\n${licence.replace(/-{2,}/g, "")}\n-->\n${symbols.join("\n")}\n</svg>\n`;
}

if (import.meta.main) await Bun.write(join(root, "site/assets/icons.svg"), await sprite());
