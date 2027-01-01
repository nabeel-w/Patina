// How much light reaches each place on the part and on the ground (#276). The part and the lamps stand still, so it is
// worked out once, from many directions, rather than again for every picture: that gives soft shadows, and dark corners
// and holes, and turning the part costs nothing more. From each direction the part is drawn as a depth map, and every
// corner of its triangles, and every place on the ground, looks up whether something lies between it and that light.
import type * as Three from "three";
import { type Box, centreOf, radiusOf, type Vec3 } from "./view.ts";

/** Directions from all around, for the light of the whole room, and towards the lamp, for its soft shadow. */
const ROOM = 128;
const LAMP = 64;
/** After this many directions the light is good enough to show. The rest are added over the next pictures. */
const FIRST = 36;
/** Corners in a row of the map. WebGL 2 promises textures of at least 2048. */
const ROW = 2048;
const DEPTH_PX = 1024;
const GROUND_PX = 512;
/** How wide the lamp is, seen from the part: the sine of half its angle. */
const LAMP_SPREAD = 0.13;
/** Triangles that may be drawn for the light in one picture, so that a large part doesn't hold up the window. */
const TRIANGLES_A_PICTURE = 2_500_000;

/** Where the lamp stands, as a direction from the part. From the front left, so that in the first view the shadow falls to the right, where it can be seen. */
const LAMP_WAY: Vec3 = [-1.1, -1.5, 3];
export const LAMP_AT = LAMP_WAY.map((it) => it / Math.hypot(...LAMP_WAY)) as Vec3;

/** The ground reaches this many times the part's radius to each side. */
export const GROUND_REACH = 2.6;

/** Steps that fill a square evenly however many are taken: the plastic number's, as the golden ratio does for a line. */
const ACROSS = 0.7548776662466927;
const AROUND = 0.5698402909980532;

/** One direction to look for light in: from the whole room, or from the lamp. */
type Direction = { towards: Vec3; from: "room" | "lamp" };

/** Every start of the list is spread evenly, so that the light is already right, if rough, before the end. */
export function directionsOfLight(): Direction[] {
  const share = (value: number) => value - Math.floor(value);
  // Each is followed by its opposite, so that no side ever gets more than another.
  const room = Array.from({ length: ROOM }, (_, it): Vec3 => {
    const pair = Math.floor(it / 2);
    const [z, turn] = [1 - 2 * share(0.5 + pair * ACROSS), 2 * Math.PI * share(0.5 + pair * AROUND)];
    const out = Math.sqrt(1 - z * z);
    const way = it % 2 ? -1 : 1;
    return [way * out * Math.cos(turn), way * out * Math.sin(turn), way * z];
  });
  // A round lamp, filled from the middle outwards in a sunflower's order, but shuffled so that any start covers it.
  const [lx, ly, lz] = LAMP_AT;
  const flat = Math.hypot(lx, ly);
  const [side, up]: [Vec3, Vec3] = [
    [-ly / flat, lx / flat, 0],
    [(-lx * lz) / flat, (-ly * lz) / flat, flat],
  ];
  const lamp = Array.from({ length: LAMP }, (_, it): Vec3 => {
    const out = LAMP_SPREAD * Math.sqrt(share(0.5 + it * ACROSS));
    const turn = 2 * Math.PI * share(0.5 + it * AROUND);
    const [a, b] = [out * Math.cos(turn), out * Math.sin(turn)];
    const c = Math.sqrt(1 - out * out);
    return [0, 1, 2].map((i) => (side[i] as number) * a + (up[i] as number) * b + (LAMP_AT[i] as number) * c) as Vec3;
  });
  return Array.from({ length: ROOM + LAMP }, (_, it) =>
    it % 3 === 2
      ? { towards: lamp[(it - 2) / 3] as Vec3, from: "lamp" as const }
      : { towards: room[it - Math.floor(it / 3)] as Vec3, from: "room" as const },
  );
}

const SEEN = `
uniform sampler2D depths;
uniform mat4 toMap;
uniform vec3 towards;
uniform float lamp;
uniform float away;
uniform float share;
float seen(vec3 at) {
  vec3 map = (toMap * vec4(at, 1.0)).xyz * 0.5 + 0.5;
  if (any(lessThan(map.xy, vec2(0.0))) || any(greaterThan(map.xy, vec2(1.0)))) return 1.0;
  float nearest = texture2D(depths, map.xy).r;
  // At 1 there is nothing that way. The ground further out lies behind the end of the map, where it would look hidden.
  return nearest >= 1.0 || map.z <= nearest ? 1.0 : 0.0;
}
/** Red and green: the room's light that arrives, and that could. Blue and alpha: the same for the lamp. */
vec4 lightAt(vec3 at, vec3 facing) {
  float along = dot(facing, towards);
  if (lamp > 0.5) return vec4(0.0, 0.0, along > 0.0 ? seen(at + facing * away) : 0.0, 1.0) * share;
  if (along <= 0.0) return vec4(0.0);
  // What comes from below has already lost some of its light to the floor.
  float strength = along * (towards.z < 0.0 ? 0.55 : 1.0);
  return vec4(strength * seen(at + facing * away), strength, 0.0, 0.0) * share;
}`;

type Map = Three.WebGLRenderTarget;

export class Shade {
  readonly #list = directionsOfLight();
  readonly #depths: Map;
  readonly #eye: Three.OrthographicCamera;
  /** The part alone, drawn only for its depth. */
  readonly #solid: Three.Scene;
  readonly #solidMesh: Three.Mesh;
  readonly #corners: Three.Points<Three.BufferGeometry, Three.ShaderMaterial>;
  readonly #floor: Three.Mesh<Three.PlaneGeometry, Three.ShaderMaterial>;
  readonly #work: Three.Scene;
  /** One is shown while the other is filled, so that moving a cut never shows half the light. */
  #shown: { corners: Map; ground: Map };
  #next: { corners: Map; ground: Map };
  readonly #values;
  #at = Number.POSITIVE_INFINITY;
  #size = 0;
  /** Whether the maps being filled are the ones shown already. */
  #filling = false;
  #centre: Vec3 = [0, 0, 0];
  #radius = 1;

  constructor(
    private readonly three: typeof Three,
    private readonly renderer: Three.WebGLRenderer,
    cut: Three.Plane,
  ) {
    this.#depths = new three.WebGLRenderTarget(DEPTH_PX, DEPTH_PX, {
      depthTexture: new three.DepthTexture(DEPTH_PX, DEPTH_PX, three.UnsignedIntType),
      generateMipmaps: false,
    });
    this.#eye = new three.OrthographicCamera(-1, 1, 1, -1, 1, 3);
    this.#solid = new three.Scene();
    this.#solidMesh = new three.Mesh(
      new three.BufferGeometry(),
      new three.MeshBasicMaterial({ colorWrite: false, side: three.DoubleSide, clippingPlanes: [cut] }),
    );
    this.#solidMesh.frustumCulled = false;
    this.#solid.add(this.#solidMesh);

    this.#values = {
      depths: { value: this.#depths.depthTexture },
      toMap: { value: new three.Matrix4() },
      towards: { value: new three.Vector3() },
      lamp: { value: 0 },
      away: { value: 0 },
      share: { value: 1 / (ROOM + LAMP) },
      size: { value: new three.Vector2(1, 1) },
      middle: { value: new three.Vector3() },
      reach: { value: 1 },
    };
    const adding = {
      uniforms: this.#values,
      blending: three.CustomBlending,
      blendSrc: three.OneFactor,
      blendDst: three.OneFactor,
      blendSrcAlpha: three.OneFactor,
      blendDstAlpha: three.OneFactor,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    } as const;
    this.#corners = new three.Points(
      new three.BufferGeometry(),
      new three.ShaderMaterial({
        ...adding,
        vertexShader: `${SEEN}
uniform vec2 size;
varying vec4 vLight;
void main() {
  vec2 cell = vec2(float(gl_VertexID % ${ROW}), float(gl_VertexID / ${ROW})) + 0.5;
  gl_Position = vec4(cell / size * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
  vLight = lightAt(position, normal);
}`,
        fragmentShader: "varying vec4 vLight;\nvoid main() { gl_FragColor = vLight; }",
      }),
    );
    this.#corners.frustumCulled = false;
    this.#floor = new three.Mesh(
      new three.PlaneGeometry(2, 2),
      new three.ShaderMaterial({
        ...adding,
        vertexShader:
          "varying vec2 vAt;\nvoid main() { vAt = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }",
        fragmentShader: `${SEEN}
uniform vec3 middle;
uniform float reach;
varying vec2 vAt;
void main() { gl_FragColor = lightAt(vec3(middle.xy + vAt * reach, middle.z), vec3(0.0, 0.0, 1.0)); }`,
      }),
    );
    this.#floor.frustumCulled = false;
    this.#work = new three.Scene();
    this.#work.add(this.#corners, this.#floor);
    this.#shown = { corners: this.#map(ROW, 1), ground: this.#map(GROUND_PX, GROUND_PX) };
    this.#next = { corners: this.#map(ROW, 1), ground: this.#map(GROUND_PX, GROUND_PX) };
  }

  #map(width: number, height: number): Map {
    const { three } = this;
    const filter = width === ROW ? three.NearestFilter : three.LinearFilter;
    return new three.WebGLRenderTarget(width, height, {
      type: three.HalfFloatType,
      minFilter: filter,
      magFilter: filter,
      depthBuffer: false,
      generateMipmaps: false,
    });
  }

  /** The light on each corner, in the order of the triangles, and on the ground around the part. */
  get maps() {
    return { corners: this.#shown.corners.texture, ground: this.#shown.ground.texture };
  }

  /** Whether more directions are still to come. */
  get busy() {
    return this.#at < this.#list.length;
  }

  /** Another part. Its light is worked out at once as far as is needed to show it. */
  setPart(geometry: Three.BufferGeometry, box: Box) {
    this.#solidMesh.geometry = geometry;
    this.#corners.geometry = geometry;
    this.#centre = centreOf(box);
    this.#radius = radiusOf(box);
    const corners = geometry.getAttribute("position").count;
    this.#size = Math.max(1, Math.ceil(corners / ROW));
    this.#values.size.value.set(ROW, this.#size);
    this.#values.middle.value.set(this.#centre[0], this.#centre[1], box.min[2]);
    this.#values.reach.value = this.#radius * GROUND_REACH;
    // About two cells of the depth map, or each triangle would shade itself.
    this.#values.away.value = (this.#radius * 2 * 2.2) / DEPTH_PX;
    this.again();
    this.more(FIRST);
  }

  /** Starts over, as after a cut. What was worked out before is shown until the new light is good enough. */
  again() {
    this.#at = 0;
    for (const map of [this.#next, this.#shown])
      if (map.corners.height !== this.#size) map.corners.setSize(ROW, this.#size);
  }

  /** Adds the light from the next few directions. Returns whether what is shown has changed. */
  more(count = Math.max(2, Math.min(16, Math.floor((TRIANGLES_A_PICTURE * 3) / this.#cornersShown)))): boolean {
    if (!this.busy) return false;
    const { renderer } = this;
    const before = { target: renderer.getRenderTarget(), autoClear: renderer.autoClear };
    renderer.autoClear = false;
    const first = this.#at === 0;
    for (let it = 0; it < count && this.busy; it++) this.#add(this.#list[this.#at++] as Direction, first && it === 0);
    renderer.setRenderTarget(before.target);
    renderer.autoClear = before.autoClear;
    if (this.#at < FIRST) return false;
    // From here on, the maps being filled are the ones shown.
    if (!this.#filling) {
      [this.#shown, this.#next] = [this.#next, this.#shown];
      this.#filling = true;
    }
    return true;
  }

  get #cornersShown() {
    return Math.max(1, this.#corners.geometry.getAttribute("position")?.count ?? 1);
  }

  #add({ towards, from }: Direction, fresh: boolean) {
    const { renderer } = this;
    if (fresh) this.#filling = false;
    const maps = this.#filling ? this.#shown : this.#next;
    const [x, y, z] = this.#centre;
    const radius = this.#radius * 1.01;
    const eye = this.#eye;
    Object.assign(eye, { left: -radius, right: radius, top: radius, bottom: -radius, near: radius, far: radius * 3 });
    eye.position.set(x + towards[0] * radius * 2, y + towards[1] * radius * 2, z + towards[2] * radius * 2);
    eye.up.set(...((Math.abs(towards[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]) as Vec3));
    eye.lookAt(x, y, z);
    eye.updateProjectionMatrix();
    eye.updateMatrixWorld();
    renderer.setRenderTarget(this.#depths);
    renderer.clear();
    renderer.render(this.#solid, eye);

    this.#values.toMap.value.multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse);
    this.#values.towards.value.set(...towards);
    this.#values.lamp.value = from === "lamp" ? 1 : 0;
    for (const which of ["corners", "ground"] as const) {
      this.#corners.visible = which === "corners";
      this.#floor.visible = which === "ground";
      renderer.setRenderTarget(maps[which]);
      if (fresh) renderer.clear();
      renderer.render(this.#work, eye);
    }
  }

  stop() {
    for (const { corners, ground } of [this.#shown, this.#next]) {
      corners.dispose();
      ground.dispose();
    }
    this.#depths.depthTexture?.dispose();
    this.#depths.dispose();
    (this.#solidMesh.material as Three.Material).dispose();
    this.#corners.material.dispose();
    this.#floor.geometry.dispose();
    this.#floor.material.dispose();
  }
}

/** Reads the map of the corners in the part's own vertex shader: how much of the room and of the lamp each one sees. */
export const SHADE_IN_VERTEX = `
vec4 lightHere = texelFetch(partLight, ivec2(gl_VertexID % ${ROW}, gl_VertexID / ${ROW}), 0);
vLit = vec2(lightHere.r / max(lightHere.g, 0.0001), lightHere.b / max(lightHere.a, 0.0001));`;
