// Where the grid is drawn for each place that the person looks from (#278). How it looks was checked by eye: see the README.
import { expect, test } from "bun:test";
import * as three from "three";
import { Ground } from "./ground.ts";

test("from below, the ground is drawn behind the part, and from above under it as before", () => {
  const had = globalThis.document;
  const canvas = { width: 1, height: 1, getContext: () => null };
  globalThis.document = { createElement: () => canvas } as unknown as Document;
  try {
    const scene = new three.Scene();
    const ground = new Ground(three, scene);
    ground.setPart({ min: [0, 0, 5], max: [60, 40, 15] });
    ground.setGrid(true);
    const board = scene.children[0] as three.Mesh<three.PlaneGeometry, three.ShaderMaterial>;
    const camera = new three.PerspectiveCamera();
    const below = (z: number) => {
      camera.position.set(200, -200, z);
      ground.face(camera);
      return board.material.uniforms.below?.value;
    };
    expect([below(100), below(5.1), below(4.9), below(-100), below(100)]).toEqual([0, 0, 1, 1, 0]);
    // Behind everything, but still inside what the camera draws.
    expect(board.material.vertexShader).toContain("if (below > 0.5) gl_Position.z = gl_Position.w * 0.999999;");
    expect(board.material.depthTest).toBe(true);
    ground.stop();
  } finally {
    globalThis.document = had;
  }
});
