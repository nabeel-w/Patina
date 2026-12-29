// The light on the part (#235): a small photo studio, drawn once and then reflected by the metal. Copper has little
// colour of its own to show: it looks like metal because of what it mirrors, so an empty dark room would leave it flat.
import type * as Three from "three";

/** A lamp: a glowing board that faces the part. `at` is a direction from the part, with z up. */
type Lamp = { at: [number, number, number]; width: number; height: number; colour: string; strength: number };

const LAMPS: Lamp[] = [
  // The main one: large and slightly warm, above and to the front.
  { at: [5, -6, 7], width: 7, height: 6, colour: "#fff1e0", strength: 9 },
  // A cooler one opposite, so that the far side has a shape too.
  { at: [-8, 1, 4], width: 5, height: 7, colour: "#d6e6f5", strength: 4.5 },
  // Low at the front, for the upright faces that look at the person.
  { at: [3, -9, 0.5], width: 10, height: 4, colour: "#fff6ec", strength: 2.6 },
  // Narrow strips behind and beside, for bright lines along the edges.
  { at: [-3, 9, 3], width: 9, height: 1.2, colour: "#ffffff", strength: 11 },
  { at: [9, 5, 1], width: 1, height: 8, colour: "#ffe3c4", strength: 7 },
  // Overhead, so that flat tops aren't dark.
  { at: [0, 0, 10], width: 8, height: 8, colour: "#ffffff", strength: 2.4 },
];

/** What the metal reflects. The caller lets go of it with `dispose`. */
export function studio(three: typeof Three, renderer: Three.WebGLRenderer): Three.WebGLRenderTarget {
  const room = new three.Scene();
  const things: { dispose(): void }[] = [];
  const add = (geometry: Three.BufferGeometry, material: Three.Material) => {
    things.push(geometry, material);
    const mesh = new three.Mesh(geometry, material);
    room.add(mesh);
    return mesh;
  };
  // Walls that fade from a warm floor to a dim ceiling, so that nothing reflects pure black.
  const walls = new three.SphereGeometry(20, 32, 16);
  const colours: number[] = [];
  const [floor, ceiling] = [new three.Color("#a08c78"), new three.Color("#777a7d")];
  const heights = walls.getAttribute("position");
  for (let it = 0; it < heights.count; it++) {
    const colour = floor.clone().lerp(ceiling, (heights.getZ(it) / 20 + 1) / 2);
    colours.push(colour.r, colour.g, colour.b);
  }
  walls.setAttribute("color", new three.Float32BufferAttribute(colours, 3));
  add(walls, new three.MeshBasicMaterial({ vertexColors: true, side: three.BackSide }));
  for (const { at, width, height, colour, strength } of LAMPS) {
    const lamp = add(
      new three.PlaneGeometry(width, height),
      new three.MeshBasicMaterial({ color: new three.Color(colour).multiplyScalar(strength), side: three.DoubleSide }),
    );
    lamp.position.set(...at);
    lamp.up.set(0, 0, 1);
    lamp.lookAt(0, 0, 0);
  }
  const maker = new three.PMREMGenerator(renderer);
  const made = maker.fromScene(room, 0.03, 0.1, 100);
  maker.dispose();
  for (const it of things) it.dispose();
  return made;
}
