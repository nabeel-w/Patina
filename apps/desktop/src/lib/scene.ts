// The part on screen, in three.js (#52), apart from React, because three.js changes it in place. The scene stays while
// the part changes, so that moving a size doesn't move the camera. What it draws is only the shape and a simulation's
// colours. Whether the part passed is the core's to say, and the patina only repeats it (decision 46).
import { COLOURS } from "@patina/ui";
import type * as Three from "three";
import { normalsOf } from "./normals.ts";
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
  update(): boolean;
  dispose(): void;
  addEventListener(type: string, listener: () => void): void;
};

/** How long the verdigris takes to spread, and the camera to turn. */
const PATINA_MS = 2_600;
const TURN_MS = 260;

export const lessMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How the bare metal looks. A simulation's colours take no light from the scene: `#dress` says how. */
const METAL = { metalness: 0.85, roughness: 0.36, envMapIntensity: 1.25 };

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
  /** The lamp that casts the shadows. It stays with the part, so they stay put while the camera moves. */
  readonly #lamp: Three.DirectionalLight;
  readonly #ground: Three.Mesh<Three.PlaneGeometry, Three.ShadowMaterial>;
  readonly #resize: ResizeObserver;
  /** The size of the panel that the picture was last made for. */
  #fitted: [number, number] = [0, 0];
  #turning = 0;
  #spreading = 0;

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
    // See-through, so that the panel's own soft background shows behind the part.
    this.#renderer = new three.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    this.#renderer.setPixelRatio(window.devicePixelRatio);
    this.#renderer.localClippingEnabled = true;
    // Keeps the copper's own colour in bright places, where others wash it out.
    this.#renderer.toneMapping = three.NeutralToneMapping;
    this.#renderer.shadowMap.enabled = true;
    // Soft by itself since three.js took PCFSoftShadowMap away. The lamp's radius says how soft.
    this.#renderer.shadowMap.type = three.PCFShadowMap;
    // The part and the lamp stand still, so the shadows are drawn again only when the part changes or is cut.
    this.#renderer.shadowMap.autoUpdate = false;
    host.replaceChildren(this.#renderer.domElement);

    this.#scene = new three.Scene();
    this.#camera = new three.PerspectiveCamera(35, 1, 0.1, 1000);
    this.#camera.up.set(0, 0, 1);
    this.#studio = studio(three, this.#renderer);
    this.#scene.environment = this.#studio.texture;
    this.#lamp = new three.DirectionalLight("#fff1e0", 2.6);
    this.#lamp.castShadow = true;
    this.#lamp.shadow.mapSize.set(2048, 2048);
    this.#lamp.shadow.radius = 5;
    this.#lamp.shadow.intensity = 0.6;
    this.#scene.add(this.#lamp, this.#lamp.target);
    // A weak one that comes along with the camera, so that no side is ever too dark to see.
    const torch = new three.DirectionalLight("#ffffff", 0.7);
    torch.position.set(0.4, 0.6, 1);
    this.#camera.add(torch);
    this.#scene.add(this.#camera);

    this.#ground = new three.Mesh(new three.PlaneGeometry(1, 1), new three.ShadowMaterial({ opacity: 0.6 }));
    this.#ground.receiveShadow = true;
    this.#scene.add(this.#ground);

    this.#plane = new three.Plane(new three.Vector3(0, 0, -1), Number.MAX_VALUE);
    const material = new three.MeshStandardMaterial({
      color: COLOURS.copper,
      ...METAL,
      clippingPlanes: [this.#plane],
      clipShadows: true,
      side: three.DoubleSide,
    });
    material.onBeforeCompile = (shader) => this.#dress(shader);
    this.#mesh = new three.Mesh(new three.BufferGeometry(), material);
    this.#mesh.castShadow = true;
    this.#mesh.receiveShadow = true;
    this.#scene.add(this.#mesh);

    this.#marker = new three.Mesh(
      new three.SphereGeometry(1, 24, 16),
      new three.MeshBasicMaterial({ color: COLOURS.crimson, wireframe: true }),
    );
    this.#marker.visible = false;
    this.#scene.add(this.#marker);

    this.#controls = controls(this.#camera, this.#renderer.domElement);
    this.#controls.addEventListener("change", () => this.#draw());
    // The person's own hand always wins over a turn that is still going.
    this.#controls.addEventListener("start", () => cancelAnimationFrame(this.#turning));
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
    this.#lightFor(box);
    if (turn) this.look("isometric", undefined, false);
    else this.#draw();
  }

  /** A colour for each corner, from a simulation, or the plain metal. */
  setColours(colours: Float32Array | undefined) {
    const { material, geometry } = this.#mesh;
    material.vertexColors = colours !== undefined;
    if (colours) geometry.setAttribute("color", new this.three.BufferAttribute(asLight(colours), 3));
    material.color.set(colours ? "#ffffff" : COLOURS.copper);
    // Colours from a scale have to stay the scale's.
    material.toneMapped = colours === undefined;
    material.needsUpdate = true;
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
    this.#renderer.shadowMap.needsUpdate = true;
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
    const { target, radius } = at ?? { target: centreOf(this.#box.value), radius: radiusOf(this.#box.value) };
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
    return hit?.faceIndex ?? undefined;
  }

  stop() {
    cancelAnimationFrame(this.#turning);
    cancelAnimationFrame(this.#spreading);
    this.#resize.disconnect();
    this.#controls.dispose();
    this.#mesh.geometry.dispose();
    this.#mesh.material.dispose();
    this.#ground.geometry.dispose();
    this.#ground.material.dispose();
    this.#lamp.dispose();
    this.#studio.dispose();
    this.#renderer.dispose();
    this.canvas.remove();
  }

  /** Puts the lamp and the ground where they suit a part of this size. */
  #lightFor(box: Box) {
    const [x, y, z] = centreOf(box);
    const radius = radiusOf(box);
    // From the front left, so that in the first view the shadow falls to the right, where it can be seen.
    this.#lamp.position.set(x - radius * 1.1, y - radius * 1.5, z + radius * 3);
    this.#lamp.target.position.set(x, y, z);
    // The part and its shadow on the ground, as closely as they fit, so that the shadow's edge is fine.
    const { camera } = this.#lamp.shadow;
    const reach = radius * 1.15;
    Object.assign(camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: radius, far: radius * 7 });
    camera.updateProjectionMatrix();
    // Moved a little along the surface, or each triangle would shade itself.
    this.#lamp.shadow.normalBias = radius / 250;
    this.#ground.position.set(x, y, box.min[2] - radius / 400);
    this.#ground.scale.setScalar(radius * 8);
    this.#renderer.shadowMap.needsUpdate = true;
  }

  #fit() {
    const { clientWidth, clientHeight } = this.host;
    if (!clientWidth || !clientHeight) return;
    this.#fitted = [clientWidth, clientHeight];
    this.#renderer.setSize(clientWidth, clientHeight);
    this.#camera.aspect = clientWidth / clientHeight;
    // Never less than half, or a very short panel would show a speck.
    this.#camera.fov = fieldOfViewFor(this.#camera.aspect, Math.max(0.5, 1 - this.captionPx / clientHeight));
    this.#camera.setViewOffset(clientWidth, clientHeight, 0, this.captionPx / 2, clientWidth, clientHeight);
    this.#camera.updateProjectionMatrix();
    this.#draw();
  }

  #draw() {
    // A new panel may have had no height until now. Drawn for another size, the part would look stretched.
    const { clientWidth, clientHeight } = this.host;
    const [width, height] = this.#fitted;
    if (clientWidth && clientHeight && (clientWidth !== width || clientHeight !== height)) return this.#fit();
    this.#renderer.render(this.#scene, this.#camera);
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
    });
    shader.vertexShader = `varying vec3 vPart;\n${shader.vertexShader.replace(
      "#include <begin_vertex>",
      "#include <begin_vertex>\nvPart = position;",
    )}`;
    shader.fragmentShader = `
uniform float patina;
uniform float partLow;
uniform float partHigh;
uniform vec3 verdigris;
varying vec3 vPart;
float patinaHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float patinaNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = smoothstep(0.0, 1.0, fract(p));
  float low = mix(mix(patinaHash(i), patinaHash(i + vec3(1, 0, 0)), f.x),
                  mix(patinaHash(i + vec3(0, 1, 0)), patinaHash(i + vec3(1, 1, 0)), f.x), f.y);
  float high = mix(mix(patinaHash(i + vec3(0, 0, 1)), patinaHash(i + vec3(1, 0, 1)), f.x),
                   mix(patinaHash(i + vec3(0, 1, 1)), patinaHash(i + vec3(1, 1, 1)), f.x), f.y);
  return mix(low, high, f.z);
}
${shader.fragmentShader
  .replace(
    "#include <color_fragment>",
    `#include <color_fragment>
float patinaShare = 0.0;
#ifndef USE_COLOR
if (patina > 0.0) {
  float size = max(partHigh - partLow, 0.001);
  vec3 at = vPart / size;
  float patches = 0.65 * patinaNoise(at * 5.0) + 0.35 * patinaNoise(at * 17.0);
  float reach = 0.6 * clamp((vPart.z - partLow) / size, 0.0, 1.0) + 0.6 * patches;
  patinaShare = smoothstep(0.0, 0.25, patina * 1.45 - reach) * smoothstep(0.12, 0.5, patches + 0.12);
  // Darker where it is thin, as the copper oxide under it is.
  diffuseColor.rgb = mix(diffuseColor.rgb, verdigris * mix(0.38, 0.72, patches), 0.94 * patinaShare);
}
#endif`,
  )
  .replace(
    "#include <opaque_fragment>",
    // A colour that stands for a value stays as it is on the scale, whatever the lamps do. Sides that face away are only
    // a little darker, so that the shape still shows.
    `#ifdef USE_COLOR
outgoingLight = diffuseColor.rgb * (0.8 + 0.2 * clamp(dot(normal, normalize(vec3(0.25, 0.6, 0.75))), 0.0, 1.0));
#endif
#include <opaque_fragment>`,
  )
  .replace(
    "#include <metalnessmap_fragment>",
    // Verdigris is a crust, not a metal, so it is dull where it lies thick.
    "#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - 0.85 * patinaShare;\nroughnessFactor = mix(roughnessFactor, 0.72, patinaShare);",
  )}`;
  }
}
