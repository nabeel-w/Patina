import manifest from "../package.json" with { type: "json" };

/** Set by scripts/installer.ts for a release. */
declare const PATINA_VERSION: string | undefined;

/** Patina's own version, such as 0.1.0. From a source checkout it is 0.0.0. */
export const VERSION: string = typeof PATINA_VERSION === "string" ? PATINA_VERSION : manifest.version;
