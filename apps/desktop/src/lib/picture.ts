// Puts the scene on the canvas (#276). While the part turns, each picture is drawn once, with four samples in each
// pixel. Once it rests, more pictures of the same view are drawn, each moved by less than a pixel, and their average
// has edges without steps, also on an ordinary screen. Then nothing is drawn until something changes.
import type * as Three from "three";

/** Pictures in the average. */
export const PICTURES = 16;

/** Where in its pixel each picture looks, from -0.5 to 0.5. The first is in the middle. */
export function lookInPixel(index: number): [number, number] {
  if (index === 0) return [0, 0];
  const spread = (base: number) => {
    let [value, part, rest] = [0, 1 / base, index];
    while (rest > 0) {
      value += (rest % base) * part;
      rest = Math.floor(rest / base);
      part /= base;
    }
    return value - 0.5;
  };
  return [spread(2), spread(3)];
}

export class Picture {
  readonly #one: Three.WebGLRenderTarget;
  readonly #sum: Three.WebGLRenderTarget;
  readonly #scene: Three.Scene;
  readonly #board: Three.Mesh<Three.PlaneGeometry, Three.Material>;
  readonly #eye: Three.OrthographicCamera;
  readonly #add: Three.ShaderMaterial;
  readonly #show: Three.ShaderMaterial;
  #count = 0;

  constructor(
    three: typeof Three,
    private readonly renderer: Three.WebGLRenderer,
  ) {
    const type = three.HalfFloatType;
    this.#one = new three.WebGLRenderTarget(1, 1, { type, samples: 4, generateMipmaps: false });
    this.#sum = new three.WebGLRenderTarget(1, 1, { type, depthBuffer: false, generateMipmaps: false });
    const vertexShader = "varying vec2 vAt;\nvoid main() { vAt = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";
    const plain = { vertexShader, depthTest: false, depthWrite: false, transparent: true } as const;
    this.#add = new three.ShaderMaterial({
      ...plain,
      uniforms: { picture: { value: this.#one.texture } },
      fragmentShader:
        "uniform sampler2D picture;\nvarying vec2 vAt;\nvoid main() { gl_FragColor = texture2D(picture, vAt); }",
      blending: three.CustomBlending,
      blendSrc: three.OneFactor,
      blendDst: three.OneFactor,
      blendSrcAlpha: three.OneFactor,
      blendDstAlpha: three.OneFactor,
    });
    this.#show = new three.ShaderMaterial({
      ...plain,
      uniforms: { picture: { value: this.#sum.texture }, count: { value: 1 } },
      // Tones and the screen's own colours are for a colour by itself, not for one already mixed with the background.
      fragmentShader: `uniform sampler2D picture;
uniform float count;
varying vec2 vAt;
void main() {
  vec4 mean = texture2D(picture, vAt) / count;
  float cover = clamp(mean.a, 0.0, 1.0);
  gl_FragColor = vec4(cover > 0.0 ? mean.rgb / cover : vec3(0.0), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor = vec4(gl_FragColor.rgb * cover, cover);
}`,
      blending: three.NoBlending,
    });
    this.#scene = new three.Scene();
    this.#board = new three.Mesh(new three.PlaneGeometry(2, 2), this.#show);
    this.#board.frustumCulled = false;
    this.#scene.add(this.#board);
    this.#eye = new three.OrthographicCamera();
  }

  /** In the screen's own pixels. */
  setSize(width: number, height: number) {
    this.#one.setSize(width, height);
    this.#sum.setSize(width, height);
    this.#count = 0;
  }

  /** Colours from a scale have to stay the scale's. */
  set toned(toned: boolean) {
    this.#show.toneMapped = toned;
    this.#show.needsUpdate = true;
  }

  get done() {
    return this.#count >= PICTURES;
  }

  /** The next picture will be the first of a new average. */
  again() {
    this.#count = 0;
  }

  /** Draws one more picture and shows the average. `draw` is told where in its pixel to look. */
  next(draw: (inPixel: [number, number]) => void) {
    const { renderer } = this;
    renderer.setRenderTarget(this.#one);
    renderer.clear();
    draw(lookInPixel(this.#count));
    renderer.setRenderTarget(this.#sum);
    if (this.#count === 0) renderer.clear();
    this.#board.material = this.#add;
    renderer.render(this.#scene, this.#eye);
    this.#count++;
    renderer.setRenderTarget(null);
    this.#show.uniforms.count = { value: this.#count };
    this.#board.material = this.#show;
    renderer.render(this.#scene, this.#eye);
  }

  stop() {
    this.#one.dispose();
    this.#sum.dispose();
    this.#add.dispose();
    this.#show.dispose();
    this.#board.geometry.dispose();
  }
}
