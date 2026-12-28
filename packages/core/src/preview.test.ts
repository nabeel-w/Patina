// What the core gives the terminal app's preview (#173), with a stand-in for the worker's drawing.
import { describe, expect, test } from "bun:test";
import type { Core, RenderRequest } from "@patina/mcp";
import { previewFor } from "./preview.ts";

const signal = new AbortController().signal;

function core(answer: Awaited<ReturnType<Core["render"]>>) {
  const asked: RenderRequest[] = [];
  return {
    asked,
    core: () => ({
      render: async (request: RenderRequest) => {
        asked.push(request);
        return answer;
      },
    }),
  };
}

describe("the part for the terminal app", () => {
  test("draws one view at the size asked, and says which part it is and its scale", async () => {
    const png = new Uint8Array([1, 2, 3]);
    const stand = core({
      ok: true,
      images: [{ png, view: { azimuthDeg: 0, elevationDeg: 90 }, mmPerPixel: 0.125 }],
      part: { from: "build", voxelSizeMm: 0.5, sizeMm: [40, 20, 10], parameters: [], changedFrom: [] },
    });
    const preview = await previewFor("/work", stand.core)("top", { widthPx: 600, heightPx: 400 }, signal);
    expect(stand.asked).toEqual([{ views: [{ azimuthDeg: 0, elevationDeg: 90 }], widthPx: 600, heightPx: 400 }]);
    expect(preview).toEqual({
      png,
      caption:
        "This is the part from the last build, at 0.5 mm voxels: 40.0 × 20.0 × 10.0 mm. From above, 0.125 mm per pixel. The image shows the shape only, not whether it passes.",
    });
  });

  test("says when the part may be out of date", async () => {
    const stand = core({
      ok: true,
      images: [{ png: new Uint8Array(), view: { azimuthDeg: 45, elevationDeg: 35.264 }, mmPerPixel: 1.5 }],
      part: { from: "check", voxelSizeMm: 0.25, sizeMm: [1, 2, 3], parameters: [], changedFrom: ["the model"] },
    });
    const preview = await previewFor("/work", stand.core)("isometric", { widthPx: 10, heightPx: 10 }, signal);
    expect("caption" in preview && preview.caption).toContain("It may not be the current part: the model no longer");
    expect("caption" in preview && preview.caption).toContain("Isometric view, 1.50 mm per pixel.");
  });

  test("passes on why there is nothing to draw", async () => {
    const stand = core({ ok: false, message: "There is no part to draw yet. Build or check it first." });
    expect(await previewFor("/work", stand.core)("front", { widthPx: 10, heightPx: 10 }, signal)).toEqual({
      problem: "There is no part to draw yet. Build or check it first.",
    });
  });

  test("refuses a view it doesn't know, without drawing", async () => {
    const stand = core({ ok: false, message: "" });
    const draw = previewFor("/work", stand.core);
    expect(await draw("bottom" as never, { widthPx: 10, heightPx: 10 }, signal)).toEqual({
      problem: "There is no view called bottom.",
    });
    expect(await draw("toString" as never, { widthPx: 10, heightPx: 10 }, signal)).toMatchObject({
      problem: expect.any(String),
    });
    expect(stand.asked).toEqual([]);
  });
});
