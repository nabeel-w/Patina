// What the part stands on (#276): its soft shadow, and a grid in millimetres with the origin. The grid lies under the
// part rather than at z = 0, where it would cut through any part that reaches below it, and the origin is marked at its
// true place. Their colours are neutral, because red, green and amber are only for results.
import { COLOURS } from "@patina/ui";
import type * as Three from "three";
import { GROUND_REACH } from "./shade.ts";
import { type Box, centreOf, edgesForNumbers, type Grid, gridFor, gridNumbers, radiusOf } from "./view.ts";

export class Ground {
  readonly #board: Three.Mesh<Three.PlaneGeometry, Three.ShaderMaterial>;
  /** The numbers and the origin, made again for each part. */
  readonly #marks: Three.Group;
  #numbers: { sprite: Three.Sprite; axis: 0 | 1; at: number }[] = [];
  #made: { dispose(): void }[] = [];
  #grid: Grid | undefined;
  #box: Box | undefined;
  #shown = false;
  /** How high the numbers are, in mm. */
  #tall = 1;

  constructor(
    private readonly three: typeof Three,
    private readonly scene: Three.Scene,
  ) {
    this.#board = new three.Mesh(
      new three.PlaneGeometry(1, 1),
      new three.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: three.DoubleSide,
        uniforms: {
          light: { value: null },
          middle: { value: new three.Vector2() },
          reach: { value: 1 },
          low: { value: new three.Vector2() },
          high: { value: new three.Vector2() },
          steps: { value: new three.Vector2(1, 1) },
          grid: { value: 0 },
          line: { value: new three.Color(COLOURS.ash) },
          zero: { value: new three.Color(COLOURS.bone) },
          below: { value: 0 },
        },
        vertexShader: `uniform float below;
varying vec2 vAt;
void main() {
  vec4 at = modelMatrix * vec4(position, 1.0);
  vAt = at.xy;
  gl_Position = projectionMatrix * viewMatrix * at;
  // Seen from below, the ground is nearer than the part and its lines would cross it. So it is drawn as if it were
  // behind everything, and the part hides it.
  if (below > 0.5) gl_Position.z = gl_Position.w * 0.999999;
}`,
        fragmentShader: `uniform sampler2D light;
uniform vec2 middle;
uniform float reach;
uniform vec2 low;
uniform vec2 high;
uniform vec2 steps;
uniform float grid;
uniform vec3 line;
uniform vec3 zero;
varying vec2 vAt;
// How much of this pixel a line covers that is so many pixels wide. Lines too close to tell apart fade to an even tone.
float cover(vec2 from, vec2 pixel, float wide) {
  vec2 share = clamp(wide * 0.5 + 0.5 - from / pixel, 0.0, 1.0);
  return max(share.x, share.y);
}
float lines(float apart, vec2 pixel, float wide) {
  vec2 from = abs(fract(vAt / apart + 0.5) - 0.5) * apart;
  float crowded = max(pixel.x, pixel.y) * 3.0 / apart;
  return cover(from, pixel, wide) * clamp(1.5 - crowded, 0.0, 1.0);
}
void main() {
  vec4 seen = texture2D(light, (vAt - middle) / reach * 0.5 + 0.5);
  float lit = 0.5 * seen.r / max(seen.g, 0.0001) + 0.5 * seen.b / max(seen.a, 0.0001);
  float far_ = length(vAt - middle) / reach;
  float near_ = gl_FrontFacing ? smoothstep(1.0, 0.25, far_) : 0.0;
  float shadow = 0.85 * (1.0 - lit) * smoothstep(0.0, 0.35, near_);
  // A little of the lamp on the floor, or a shadow on a dark one couldn't be seen.
  float pool = 0.085 * lit * near_ * near_;
  vec2 pixel = max(fwidth(vAt), vec2(1e-9));
  float drawn = 0.0;
  vec3 colour = line;
  vec2 inside = step(low - pixel, vAt) * step(vAt, high + pixel);
  if (grid > 0.5 && inside.x * inside.y > 0.0) {
    drawn = max(0.13 * lines(steps.y, pixel, 1.0), 0.34 * lines(steps.x, pixel, 1.2));
    // The lines through the origin.
    float through = cover(abs(vAt), pixel, 1.8) * 0.75;
    if (through > drawn) { drawn = through; colour = zero; }
    // A line lies in the part's shadow like the ground does.
    colour *= 1.0 - 0.55 * shadow;
  }
  float under = pool + shadow * (1.0 - pool);
  float alpha = drawn + under * (1.0 - drawn);
  if (alpha < 0.002) discard;
  gl_FragColor = vec4((colour * drawn + zero * pool * (1.0 - drawn)) / alpha, alpha);
}`,
      }),
    );
    this.#board.renderOrder = 5;
    this.#marks = new three.Group();
    this.#marks.visible = false;
    this.scene.add(this.#board, this.#marks);
  }

  setPart(box: Box) {
    const [x, y] = centreOf(box);
    const radius = radiusOf(box);
    const grid = gridFor(box);
    this.#grid = grid;
    this.#box = box;
    const { uniforms } = this.#board.material;
    uniforms.middle?.value.set(x, y);
    (uniforms.reach as { value: number }).value = radius * GROUND_REACH;
    uniforms.low?.value.set(...grid.min);
    uniforms.high?.value.set(...grid.max);
    uniforms.steps?.value.set(grid.step, grid.fine);
    // Large enough for the shadow and the grid, whichever reaches further.
    const reach = Math.max(
      radius * GROUND_REACH,
      ...[0, 1].map((it) => {
        const axis = it as 0 | 1;
        const middle = axis ? y : x;
        return Math.max(grid.max[axis] - middle, middle - grid.min[axis]) * 1.02;
      }),
    );
    this.#board.position.set(x, y, grid.z - radius / 400);
    this.#board.scale.setScalar(reach * 2);
    this.#mark();
  }

  set light(texture: Three.Texture) {
    (this.#board.material.uniforms.light as { value: Three.Texture }).value = texture;
  }

  setGrid(shown: boolean) {
    this.#shown = shown;
    (this.#board.material.uniforms.grid as { value: number }).value = shown ? 1 : 0;
    this.#marks.visible = shown;
  }

  /** Keeps the grid and its numbers off the part, wherever the person looks from. */
  face(camera: Three.Camera) {
    const grid = this.#grid;
    if (!grid || !this.#shown) return;
    const from = camera.position.toArray();
    (this.#board.material.uniforms.below as { value: number }).value = from[2] < grid.z ? 1 : 0;
    const beside = this.#tall * 1.5;
    const edges = edgesForNumbers(grid, from);
    for (const { sprite, axis, at } of this.#numbers) {
      const across = axis === 0 ? 1 : 0;
      const near = edges[across];
      sprite.position.setComponent(across, near === grid.min[across] ? near - beside : near + beside);
      // Both edges have a number at the corner where they meet, which would lie on top of each other.
      sprite.visible = axis === 0 || at !== edges[1];
    }
  }

  #mark() {
    for (const it of this.#made) it.dispose();
    this.#made = [];
    this.#numbers = [];
    this.#marks.clear();
    const [grid, box] = [this.#grid, this.#box];
    if (!grid || !box) return;
    const tall = Math.min(grid.step * 0.3, radiusOf(box) * 0.05);
    this.#tall = tall;
    for (const axis of [0, 1] as const)
      for (const { at, text } of gridNumbers(grid, axis)) {
        const sprite = this.#word(text, COLOURS.ash, tall);
        sprite.position.set(0, 0, grid.z);
        sprite.position.setComponent(axis, at);
        this.#numbers.push({ sprite, axis, at });
        this.#marks.add(sprite);
      }
    if (grid.hasOrigin) this.#origin(grid, tall);
  }

  /** Three arrows and a ball at 0, 0, 0. They also show faintly through the part, because the origin is often inside it. */
  #origin(grid: Grid, tall: number) {
    const { three } = this;
    const length = grid.step * 0.9;
    const thick = tall * 0.06;
    const ball = new three.SphereGeometry(thick * 2.6, 20, 14);
    const shaft = new three.CylinderGeometry(thick, thick, length, 12).translate(0, length / 2, 0);
    const tip = new three.ConeGeometry(thick * 3.2, thick * 10, 16).translate(0, length, 0);
    // Down to the grid, or up to it, so that the eye finds the place above or below.
    const plumb = new three.CylinderGeometry(thick * 0.5, thick * 0.5, Math.max(Math.abs(grid.z), 1e-6), 8);
    this.#made.push(ball, shaft, tip, plumb);
    for (const through of [true, false]) {
      const material = new three.MeshBasicMaterial({
        color: COLOURS.bone,
        transparent: true,
        opacity: through ? 0.3 : 1,
        depthTest: !through,
        depthWrite: false,
      });
      this.#made.push(material);
      const add = (geometry: Three.BufferGeometry) => {
        const mesh = new three.Mesh(geometry, material);
        mesh.renderOrder = through ? 7 : 8;
        this.#marks.add(mesh);
        return mesh;
      };
      add(ball);
      for (const turn of [
        [0, 0, -1],
        [0, 0, 0],
        [1, 0, 0],
      ] as const)
        for (const geometry of [shaft, tip])
          add(geometry).rotation.set((turn[0] * Math.PI) / 2, 0, (turn[2] * Math.PI) / 2);
      if (Math.abs(grid.z) > thick * 4) {
        const line = add(plumb);
        line.rotation.set(Math.PI / 2, 0, 0);
        line.position.set(0, 0, grid.z / 2);
      }
    }
    for (const [axis, name] of ["x", "y", "z"].entries()) {
      const letter = this.#word(name, COLOURS.bone, tall, true);
      letter.position.set(0, 0, 0).setComponent(axis, length + thick * 10 + tall * 0.55);
      this.#marks.add(letter);
    }
  }

  /** A word that always faces the person, `tall` mm high. */
  #word(text: string, colour: string, tall: number, through = false): Three.Sprite {
    const { three } = this;
    const canvas = document.createElement("canvas");
    const font = '500 72px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
    const pen = canvas.getContext("2d");
    if (pen) {
      pen.font = font;
      canvas.width = Math.ceil(pen.measureText(text).width) + 12;
      canvas.height = 96;
      // Changing the size forgets the font.
      pen.font = font;
      pen.fillStyle = colour;
      pen.textAlign = "center";
      pen.textBaseline = "middle";
      pen.fillText(text, canvas.width / 2, canvas.height / 2);
    }
    const map = new three.CanvasTexture(canvas);
    map.colorSpace = three.SRGBColorSpace;
    map.anisotropy = 4;
    const material = new three.SpriteMaterial({ map, transparent: true, depthWrite: false, depthTest: !through });
    this.#made.push(map, material);
    const sprite = new three.Sprite(material);
    sprite.scale.set((tall * 1.33 * canvas.width) / canvas.height, tall * 1.33, 1);
    sprite.renderOrder = through ? 9 : 6;
    return sprite;
  }

  stop() {
    for (const it of this.#made) it.dispose();
    this.#board.geometry.dispose();
    this.#board.material.dispose();
  }
}
