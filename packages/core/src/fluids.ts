// Shows the fluids that a model marks, which the worker measures as it does the regions (#71), and what the user said flows
// through them (#73).
import type { FluidSpace } from "@patina/protocol";
import type { Fluid } from "@patina/requirements";

/** One line for each fluid, with the volume that the part leaves empty for it, and its openings. */
export const describeFluids = (fluids: FluidSpace[] | undefined): string[] =>
  (fluids ?? []).map(({ name, volumeMm3, openings }) => {
    const names = openings.map((it) => it.name).join(", ");
    return `${name}: ${volumeMm3.toFixed(1)} mm³, ${names ? `with the openings ${names}` : "without openings"}`;
  });

/** What requirements.yaml says flows, for a report. */
export function describeFlow({ fluid, flow, inletTemperature }: Fluid): string {
  const own = (it: Exclude<Fluid["fluid"], "water" | undefined>) =>
    `A fluid with ${it.densityKgPerM3} kg/m³, ${it.heatCapacityJPerKgK} J/(kg K), ${it.viscosityPaS} Pa s and ${it.conductivityWPerMK} W/(m K), from ${it.source}`;
  const parts = [
    fluid === undefined ? "" : fluid === "water" ? "Water" : own(fluid),
    flow ? `${flow.value} ${flow.unit}` : "",
    inletTemperature ? `entering at ${inletTemperature.value} ${inletTemperature.unit}` : "",
  ];
  return parts.filter(Boolean).join(", ") || "Not stated";
}
