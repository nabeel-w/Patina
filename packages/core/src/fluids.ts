// Shows the fluids that a model marks. The worker measures them, as it does the regions (#71).
import type { FluidSpace } from "@patina/protocol";

/** One line for each fluid, with the volume that the part leaves empty for it, and its openings. */
export const describeFluids = (fluids: FluidSpace[] | undefined): string[] =>
  (fluids ?? []).map(({ name, volumeMm3, openings }) => {
    const names = openings.map((it) => it.name).join(", ");
    return `${name}: ${volumeMm3.toFixed(1)} mm³, ${names ? `with the openings ${names}` : "without openings"}`;
  });
