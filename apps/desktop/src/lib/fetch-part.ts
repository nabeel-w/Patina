// A part and what was simulated on it, fetched in pieces from the core.
import type { Session } from "./session.ts";
import { type Box, decodeChunks, decodeField, type Field } from "./view.ts";

export type LoadedPart = {
  positions: Float32Array;
  box: Box;
  cellMm?: number;
  fullTriangles: number;
  /** What a simulation found on each triangle, such as each load's stress, and how far a scan lies from it. */
  fields: Field[];
};

/** The part the core says is shown, a saved version's, or the design of a comparison that was built to look at. `stopped` says when it is no longer wanted. */
export async function fetchPart(
  session: Pick<Session, "request">,
  version?: number | "shown",
  stopped: () => boolean = () => false,
): Promise<LoadedPart | { problem: string }> {
  const mesh = await session.request(
    "part.mesh",
    version === undefined ? {} : version === "shown" ? { shown: true } : { version },
  );
  if ("problem" in mesh) return mesh;
  const pieces = async (id: string, count: number) => {
    const chunks: string[] = [];
    for (let index = 0; index < count; index++) {
      // A part that is no longer wanted isn't fetched further, so that it can't push out the one that is.
      if (stopped()) throw new Error("The part is no longer wanted.");
      chunks.push((await session.request("part.chunk", { id, index })).data);
    }
    return chunks;
  };
  const positions = decodeChunks(await pieces(mesh.id, mesh.chunks), mesh.triangles);
  const fields: Field[] = [];
  for (const it of mesh.stress)
    fields.push({
      kind: "stress",
      name: it.load,
      lowest: 0,
      highest: it.highestMpa,
      ...decodeField(await pieces(it.id, it.chunks), mesh.triangles, "stress"),
    });
  if (mesh.temperature)
    fields.push({
      kind: "temperature",
      name: "",
      lowest: mesh.temperature.lowestCelsius,
      highest: mesh.temperature.highestCelsius,
      ...decodeField(await pieces(mesh.temperature.id, mesh.temperature.chunks), mesh.triangles, "temperature"),
    });
  if (mesh.scan)
    fields.push({
      kind: "scan",
      name: "",
      lowest: -mesh.scan.scaleMm,
      highest: mesh.scan.scaleMm,
      ...decodeField(await pieces(mesh.scan.id, mesh.scan.chunks), mesh.triangles, "scan"),
    });
  return {
    positions,
    box: { min: mesh.min, max: mesh.max },
    cellMm: mesh.cellMm,
    fullTriangles: mesh.fullTriangles,
    fields,
  };
}
