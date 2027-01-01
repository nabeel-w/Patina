// The part on screen, in three.js (#52), apart from React, because three.js changes it in place. The scene stays while
// the part changes, so that moving a size doesn't move the camera. What it draws is only the shape and a simulation's
// colours. Whether the part passed is the core's to say, and the patina only repeats it (decision 46). The light comes
// from shade.ts, the ground and its grid from ground.ts, and picture.ts puts it all on the canvas (#276).
import { COLOURS } from "@patina/ui";
import type * as Three from "three";
import { dressed } from "./dress.ts";
import { Ground } from "./ground.ts";
import { normalsOf } from "./normals.ts";
import { Picture } from "./picture.ts";
import { LAMP_AT, SHADE_IN_VERTEX, Shade } from "./shade.ts";
import { studio } from "./studio.ts";
import {
  type Axis,
  asLight,
  type Box,
  cameraFor,
  centreOf,
  fieldOfViewFor,
  radiusOf,
  sectionPlane,
  type Vec3,
  type ViewName,
} from "./view.ts";

type Controls = {
  target: Three.Vector3;
  enableDamping: boolean;
  dampingFactor: number;
  zoomToCursor: boolean;
  update(): boolean;
  dispose(): void;
  addEventListener(type: string, listener: () => void): void;
};

/** How long the verdigris takes to spread, and the camera to turn. */
const PATINA_MS = 2_600;
const TURN_MS = 260;
/** How much more than the part the whole view holds when the grid is shown, for its numbers. */
const GRID_ROOM = 1.14;
/** How long the part rests before its picture is refined. */
const REST_MS = 90;

export const lessMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How the bare metal looks. A simulation's colours take no light from the scene: `#dress` says how. */
const METAL = { metalness: 1, roughness: 0.33, envMapIntensity: 1.35 };
/** How far the metal's own colour is from Patina's copper towards white, because real copper mirrors most light. */
const METAL_SHINE = 0.12;

/** Where the x, y and z axes point on screen, right and up, from -1 to 1. */
export type Axes = [number, number][];

export class PartScene {
  readonly #box = { value: { min: [0, 0, 0], max: [1, 1, 1] } as Box };
  /** How far the verdigris has spread, from 0 for bare copper to 1. */
  readonly #patina = { value: 0 };
  readonly #low = { value: 0 };
  readonly #high = { value: 1 };
  readonly #renderer: Three.WebGLRenderer;
  readonly #camera: Three.PerspectiveCamera;
  readonly #controls: Controls;
  readonly #scene: Three.Scene;
  readonly #mesh: Three.Mesh<Three.BufferGeometry, Three.MeshStandardMaterial>;
  readonly #plane: Three.Plane;
  readonly #marker: Three.Mesh;
  readonly #studio: Three.WebGLRenderTarget;
  readonly #shade: Shade;
  /** The light on each corner, from `#shade`. */
  readonly #light = { value: null as Three.Texture | null };
  readonly #ground: Ground;
  readonly #picture: Picture;
  /** The face of a cut: 1 while there is one, its colour, its plane, and the direction and distance of its lines. */
  readonly #face;
  readonly #resize: ResizeObserver;
  /** The size of the panel that the picture was last made for. */
  #fitted: [number, number] = [0, 0];
  #turning = 0;
  #spreading = 0;
  #frame = 0;
  /** Something changed since the last picture, and when. */
  #changed = true;
  #changedAt = 0;
  /** Whether the controls are still easing to a stop. */
  #easing = false;
  #gridShown = false;

  /** `captionPx` is how much of the bottom a caption covers. The part is drawn that much out of its way. */
  static async create(host: HTMLElement, turned: (axes: Axes) => void, captionPx = 0): Promise<PartScene> {
    const three = await import("three");
    const { OrbitControls } = await import("three/addons/controls/OrbitControls.js");
    return new PartScene(
      three,
      (camera, element) => new OrbitControls(camera, element) as unknown as Controls,
      host,
      turned,
      captionPx,
    );
  }

  private constructor(
    private readonly three: typeof Three,
    controls: (camera: Three.Camera, element: HTMLElement) => Controls,
    private readonly host: HTMLElement,
    private readonly turned: (axes: Axes) => void,
    private readonly captionPx: number,
  ) {
    // See-through, so that the panel's own soft background shows behind the part. `Picture` smooths the edges.
    this.#renderer = new three.WebGLRenderer({ antialias: false, alpha: true, powerPreference: "high-performance" });
    this.#renderer.setPixelRatio(window.devicePixelRatio);
    this.#renderer.setClearColor(0x000000, 0);
    this.#renderer.localClippingEnabled = true;
    // Keeps the copper's own colour in bright places, where others wash it out.
    this.#renderer.toneMapping = three.NeutralToneMapping;
    host.replaceChildren(this.#renderer.domElement);

    this.#scene = new three.Scene();
    this.#camera = new three.PerspectiveCamera(35, 1, 0.1, 1000);
    this.#camera.up.set(0, 0, 1);
    this.#studio = studio(three, this.#renderer);
    this.#scene.environment = this.#studio.texture;
    const lamp = new three.DirectionalLight("#fff3e4", 2.4);
    lamp.position.set(...LAMP_AT);
    this.#scene.add(lamp, this.#camera);
    // Everything from here on clears only what it draws on itself.
    this.#renderer.autoClear = false;

    this.#plane = new three.Plane(new three.Vector3(0, 0, -1), Number.MAX_VALUE);
    this.#face = {
      cutOpen: { value: 0 },
      cutColour: { value: this.#metal() },
      cutPlane: { value: new three.Vector4() },
      cutAlong: { value: new three.Vector3() },
      cutApart: { value: 1 },
    };
    const material = new three.MeshStandardMaterial({
      color: this.#metal(),
      ...METAL,
      clippingPlanes: [this.#plane],
      side: three.DoubleSide,
    });
    material.onBeforeCompile = (shader) => this.#dress(shader);
    this.#mesh = new three.Mesh(new three.BufferGeometry(), material);
    this.#scene.add(this.#mesh);
    this.#shade = new Shade(three, this.#renderer, this.#plane);
    this.#ground = new Ground(three, this.#scene);
    this.#picture = new Picture(three, this.#renderer);

    this.#marker = new three.Mesh(
      new three.SphereGeometry(1, 24, 16),
      new three.MeshBasicMaterial({ color: COLOURS.crimson, wireframe: true }),
    );
    this.#marker.visible = false;
    this.#scene.add(this.#marker);

    this.#controls = controls(this.#camera, this.#renderer.domElement);
    // The part eases to a stop, and comes closer to where the pointer is.
    this.#controls.enableDamping = !lessMotion();
    this.#controls.dampingFactor = 0.14;
    this.#controls.zoomToCursor = true;
    this.#controls.addEventListener("change", () => this.#draw());
    // The person's own hand always wins over a turn that is still going.
    this.#controls.addEventListener("start", () => {
      cancelAnimationFrame(this.#turning);
      this.#easing = true;
      this.#draw();
    });
    this.#resize = new ResizeObserver(() => this.#fit());
    this.#resize.observe(host);
    this.#fit();
  }

  get canvas() {
    return this.#renderer.domElement;
  }

  /** Puts another part in place. The camera stays, unless `turn` asks to see the whole of it. */
  setPart(positions: Float32Array, box: Box, turn: boolean) {
    const geometry = new this.three.BufferGeometry();
    geometry.setAttribute("position", new this.three.BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new this.three.BufferAttribute(normalsOf(positions), 3));
    this.#mesh.geometry.dispose();
    this.#mesh.geometry = geometry;
    this.#box.value = box;
    this.#low.value = box.min[2];
    this.#high.value = box.max[2];
    this.#shade.setPart(geometry, box);
    this.#ground.setPart(box);
    this.#takeLight();
    if (turn) this.look("isometric", undefined, false);
    else this.#draw();
  }

  /** A colour for each corner, from a simulation, or the plain metal. */
  setColours(colours: Float32Array | undefined) {
    const { material, geometry } = this.#mesh;
    material.vertexColors = colours !== undefined;
    if (colours) geometry.setAttribute("color", new this.three.BufferAttribute(asLight(colours), 3));
    material.color.set(colours ? "#ffffff" : this.#metal());
    material.needsUpdate = true;
    // Colours from a scale have to stay the scale's.
    this.#picture.toned = colours === undefined;
    // Nothing was simulated on the face of a cut, so it is grey rather than a colour that could be read as a value.
    this.#face.cutColour.value.set(colours ? COLOURS.ash : this.#metal());
    this.#draw();
  }

  /** Bare copper, the patina, or the patina spreading over it once. */
  setPatina(how: "none" | "kept" | "spread") {
    cancelAnimationFrame(this.#spreading);
    if (how !== "spread" || lessMotion()) {
      this.#patina.value = how === "none" ? 0 : 1;
      this.#draw();
      return;
    }
    const began = performance.now();
    const step = (now: number) => {
      this.#patina.value = Math.min(1, Math.max(0, now - began) / PATINA_MS);
      this.#draw();
      if (this.#patina.value < 1) this.#spreading = requestAnimationFrame(step);
    };
    this.#spreading = requestAnimationFrame(step);
  }

  /** Shows the grid, its numbers and the origin, or hides them. */
  setGrid(shown: boolean) {
    this.#gridShown = shown;
    this.#ground.setGrid(shown);
    this.#draw();
  }

  /** Cuts the part across an axis, or shows it whole. */
  setCut(cut: { axis: Axis; fraction: number } | undefined) {
    if (cut) {
      const { normal, constant } = sectionPlane(this.#box.value, cut.axis, cut.fraction);
      this.#plane.normal.set(...normal);
      this.#plane.constant = constant;
    } else {
      this.#plane.normal.set(0, 0, -1);
      this.#plane.constant = Number.MAX_VALUE;
    }
    this.#face.cutOpen.value = cut ? 1 : 0;
    const { normal, constant } = this.#plane;
    this.#face.cutPlane.value.set(normal.x, normal.y, normal.z, constant);
    // Slanted in the face, whichever way it looks.
    this.#face.cutAlong.value.set(normal.x ? 0 : 1, normal.y ? 0 : 1, normal.z ? 0 : 1).normalize();
    this.#face.cutApart.value = radiusOf(this.#box.value) / 22;
    this.#shade.again();
    this.#draw();
  }

  /** Rings a place from a result and turns to it, or takes the ring away. */
  mark(place: { atMm: Vec3; radiusMm: number } | undefined) {
    this.#marker.visible = place !== undefined;
    if (!place) return this.look("isometric");
    const radius = Math.max(place.radiusMm, radiusOf(this.#box.value) / 40);
    this.#marker.position.set(...place.atMm);
    this.#marker.scale.setScalar(radius);
    this.look("isometric", { target: place.atMm, radius: radius * 4 });
  }

  look(view: ViewName, at?: { target: Vec3; radius: number }, smooth = true) {
    const box = this.#box.value;
    const { target, radius } = at ?? {
      target: centreOf(box),
      radius: radiusOf(box) * (this.#gridShown ? GRID_ROOM : 1),
    };
    cancelAnimationFrame(this.#turning);
    const camera = this.#camera;
    const [from, aim] = [camera.position.clone(), this.#controls.target.clone()];
    const to = new this.three.Vector3(...cameraFor(view, target, radius));
    const end = new this.three.Vector3(...target);
    // Near and far hold the whole part, whatever is looked at.
    const whole = Math.max(radius, radiusOf(this.#box.value));
    camera.near = radius / 100;
    camera.far = whole * 100;
    camera.updateProjectionMatrix();
    // Around the part and not through it, so its distance and its direction change separately.
    const [start, stop] = [from.clone().sub(aim), to.clone().sub(end)];
    const put = (share: number) => {
      const away = start.clone().normalize().lerp(stop.clone().normalize(), share);
      if (away.lengthSq() < 1e-6) away.copy(stop);
      away.setLength(start.length() + (stop.length() - start.length()) * share);
      this.#controls.target.lerpVectors(aim, end, share);
      camera.position.copy(this.#controls.target).add(away);
      this.#controls.update();
      this.#draw();
    };
    if (!smooth || lessMotion()) return put(1);
    const began = performance.now();
    const step = (now: number) => {
      const share = Math.min(1, Math.max(0, now - began) / TURN_MS);
      put(share * share * (3 - 2 * share));
      if (share < 1) this.#turning = requestAnimationFrame(step);
    };
    this.#turning = requestAnimationFrame(step);
  }

  /** The triangle under the pointer that the cut leaves showing, if any. */
  triangleAt(clientX: number, clientY: number): number | undefined {
    const box = this.canvas.getBoundingClientRect();
    const pointer = new this.three.Vector2(
      ((clientX - box.left) / box.width) * 2 - 1,
      -((clientY - box.top) / box.height) * 2 + 1,
    );
    const ray = new this.three.Raycaster();
    ray.setFromCamera(pointer, this.#camera);
    const hit = ray.intersectObject(this.#mesh).find((found) => this.#plane.distanceToPoint(found.point) >= 0);
    // The inside of a surface can only be seen through the face of a cut, which hides it, and has no value of its own.
    if (!hit?.face || hit.face.normal.dot(ray.ray.direction) > 0) return undefined;
    return hit.faceIndex ?? undefined;
  }

  stop() {
    cancelAnimationFrame(this.#turning);
    cancelAnimationFrame(this.#spreading);
    cancelAnimationFrame(this.#frame);
    this.#resize.disconnect();
    this.#controls.dispose();
    this.#mesh.geometry.dispose();
    this.#mesh.material.dispose();
    this.#ground.stop();
    this.#shade.stop();
    this.#picture.stop();
    this.#studio.dispose();
    this.#renderer.dispose();
    this.canvas.remove();
  }

  #metal() {
    return new this.three.Color(COLOURS.copper).lerp(new this.three.Color("#ffffff"), METAL_SHINE);
  }

  #takeLight() {
    const { corners, ground } = this.#shade.maps;
    this.#light.value = corners;
    this.#ground.light = ground;
  }

  #fit() {
    const { clientWidth, clientHeight } = this.host;
    if (!clientWidth || !clientHeight) return;
    this.#fitted = [clientWidth, clientHeight];
    this.#renderer.setPixelRatio(window.devicePixelRatio);
    this.#renderer.setSize(clientWidth, clientHeight);
    this.#picture.setSize(this.canvas.width, this.canvas.height);
    this.#camera.aspect = clientWidth / clientHeight;
    // Never less than half, or a very short panel would show a speck.
    this.#camera.fov = fieldOfViewFor(this.#camera.aspect, Math.max(0.5, 1 - this.captionPx / clientHeight));
    this.#aim([0, 0]);
    // Changing its size has emptied the canvas, so it is filled again before anyone sees it.
    this.#changed = true;
    this.#step();
  }

  /** Looks past the caption, and a part of a pixel aside. */
  #aim([x, y]: [number, number]) {
    const [width, height] = this.#fitted;
    const pixel = 1 / this.#renderer.getPixelRatio();
    this.#camera.setViewOffset(width, height, x * pixel, this.captionPx / 2 + y * pixel, width, height);
    this.#camera.updateProjectionMatrix();
  }

  /** Something changed. However often that is, it is drawn once for each picture on the screen. */
  #draw() {
    this.#changed = true;
    this.#changedAt = performance.now();
    this.#ask();
  }

  #ask() {
    if (!this.#frame) this.#frame = requestAnimationFrame(() => this.#step());
  }

  /** One picture: what changed, or a little more of the light, or a finer picture of a part that rests. */
  #step() {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    // A new panel may have had no height until now. Drawn for another size, the part would look stretched.
    const { clientWidth, clientHeight } = this.host;
    const [width, height] = this.#fitted;
    if (!clientWidth || !clientHeight) return;
    if (clientWidth !== width || clientHeight !== height) return this.#fit();
    // This says "change" itself when the camera moved.
    if (this.#easing) this.#easing = this.#controls.update();
    if (this.#shade.more()) {
      this.#takeLight();
      this.#changed = true;
    }
    const moved = this.#changed;
    this.#changed = false;
    if (moved) this.#picture.again();
    // The light first, and then the finer edges, because new light starts the picture over.
    const rested = !this.#shade.busy && performance.now() - this.#changedAt > REST_MS;
    if (moved || (rested && !this.#picture.done)) {
      this.#ground.face(this.#camera);
      this.#picture.next((inPixel) => {
        this.#aim(inPixel);
        this.#renderer.render(this.#scene, this.#camera);
      });
    }
    if (moved) this.#tellAxes();
    if (this.#easing || this.#shade.busy || !this.#picture.done) this.#ask();
  }

  #tellAxes() {
    const right = new this.three.Vector3().setFromMatrixColumn(this.#camera.matrixWorld, 0);
    const up = new this.three.Vector3().setFromMatrixColumn(this.#camera.matrixWorld, 1);
    this.turned([
      [right.x, up.x],
      [right.y, up.y],
      [right.z, up.z],
    ]);
  }

  /**
   * What the plain metal can't do by itself. Verdigris starts low on the part and in patches, as
   * on real copper, and at 1 covers nearly all of it. A simulation's colours stay those of their scale.
   */
  #dress(shader: Three.WebGLProgramParametersWithUniforms) {
    Object.assign(shader.uniforms, {
      patina: this.#patina,
      partLow: this.#low,
      partHigh: this.#high,
      verdigris: { value: new this.three.Color(COLOURS.verdigris) },
      partLight: this.#light,
      ...this.#face,
      cutInk: { value: new this.three.Color(COLOURS.soot) },
    });
    shader.vertexShader = `varying vec3 vPart;
varying vec2 vLit;
uniform highp sampler2D partLight;
${shader.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>\nvPart = position;${SHADE_IN_VERTEX}`)}`;
    shader.fragmentShader = dressed(shader.fragmentShader);
  }
}
