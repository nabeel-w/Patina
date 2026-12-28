// The part for the terminal app's preview (#173). The worker draws it from the last build, as it does for the MCP
// render tool, and the app gets the image and the words under it. The app never reads the project's files itself.
import { type Core, describePart, VIEWS } from "@patina/mcp";
import type { DrawPreview, PreviewView } from "@patina/tui";
import { projectCore } from "./mcp.ts";

const NAMES: Record<PreviewView, string> = {
  isometric: "Isometric view",
  front: "From the front",
  top: "From above",
  right: "From the right",
};

/** Draws one view of the last part built in the project. */
export function previewFor(
  project: string,
  core: () => Pick<Core, "render"> = () => projectCore(project),
): DrawPreview {
  return async (view, size, signal) => {
    // Only the four views the app offers, and never a name that every object has, such as "toString".
    const angle = Object.hasOwn(NAMES, view) && Object.hasOwn(VIEWS, view) ? VIEWS[view] : undefined;
    if (!angle) return { problem: `There is no view called ${view}.` };
    const result = await core().render({ views: [angle], widthPx: size.widthPx, heightPx: size.heightPx }, signal);
    if (!result.ok) return { problem: result.message };
    const [image] = result.images;
    if (!image) return { problem: "The worker drew no image. Build the part again, then show it." };
    const scale = image.mmPerPixel.toFixed(image.mmPerPixel < 1 ? 3 : 2);
    return {
      png: image.png,
      caption: `${describePart(result.part)} ${NAMES[view]}, ${scale} mm per pixel. The image shows the shape only, not whether it passes.`,
    };
  };
}
