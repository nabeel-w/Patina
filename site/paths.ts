import { join } from "node:path";

export const root = join(import.meta.dir, "..");
export const REPO = "https://github.com/nabeel-w/Patina";
/** Where GitHub Pages serves this repository. Every address on the site starts with it. */
export const SITE = "https://nabeel-w.github.io/Patina";
/** The same, as a path. */
export const BASE = "/Patina";

export const toHtml = (text: string) =>
  text.replace(/[&<>"]/g, (it) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[it] as string);
export const fromHtml = (html: string) =>
  html.replace(
    /&(amp|lt|gt|quot|#39);/g,
    (_, it) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[it as string] as string,
  );
