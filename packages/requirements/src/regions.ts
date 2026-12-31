// Which regions carry a load, a support or heat, or are where a simulated answer is read, and which of those the user hasn't held in place yet (#89).
import { checks, isSimulated } from "./checks.ts";
import type { Requirements } from "./parse.ts";

/** Every region whose place and size change the answer of a simulated check that the file asks for. */
export function carryingRegions({ loads, supports, carries, heat, requirements }: Requirements): string[] {
  const simulated = requirements.filter((it) => isSimulated(it.check));
  const asked = new Set(simulated.map((it) => it.load));
  const carrying = [
    ...loads.filter((it) => asked.has(it.name)),
    // Every support acts together with each load.
    ...(simulated.some((it) => it.load !== undefined || checks[it.check]?.supports) ? supports : []),
    ...(simulated.some((it) => checks[it.check]?.supports) ? (carries ?? []) : []),
    ...(simulated.some((it) => it.heated || checks[it.check]?.heat) ? heat : []),
    // Where the answer is read.
    ...simulated,
  ];
  return [...new Set(carrying.flatMap((it) => it.region ?? []))];
}

/** Those that a model could shrink or move without anything noticing, because the file doesn't limit them. */
export function openRegions(file: Requirements): string[] {
  const limited = new Set(file.regions.map((it) => it.region));
  return carryingRegions(file).filter((it) => !limited.has(it));
}
