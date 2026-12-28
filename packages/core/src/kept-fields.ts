// How fields that are only for showing are recorded beside a kept part (#57). Never a result.
import type { BuildResult } from "@patina/protocol";
import { z } from "zod";

/** The temperature on each triangle of a kept part, from the heat in requirements.yaml, for the desktop app (#57). Never a result. */
export const KeptTemperature = z.object({
  file: z.literal("temperature.bin"),
  triangles: z.number().int().nonnegative(),
  lowestCelsius: z.number(),
  highestCelsius: z.number(),
});
export type KeptTemperature = z.infer<typeof KeptTemperature>;

/** How a build's temperatures are recorded beside its part. */
export function keptTemperature(result: BuildResult): KeptTemperature | undefined {
  const it = result.temperatureField;
  return it
    ? {
        file: "temperature.bin",
        triangles: it.triangles,
        lowestCelsius: it.lowestCelsius,
        highestCelsius: it.highestCelsius,
      }
    : undefined;
}
