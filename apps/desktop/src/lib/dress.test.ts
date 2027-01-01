// A colour that stands for a value has to be the scale's (#276). What the graphics card then draws was compared pixel by
// pixel: see the README.
import { expect, test } from "bun:test";
import * as three from "three";
import { dressed } from "./dress.ts";
import { Picture } from "./picture.ts";

const metal = three.ShaderLib.physical.fragmentShader;

/** The shader as the card reads it for a part with a simulation's colours, or for plain metal. */
function read(shader: string, coloured: boolean): string {
  const kept: boolean[] = [];
  const lines: string[] = [];
  for (const line of shader.split("\n")) {
    const word = line.trim();
    if (word.startsWith("#if")) {
      kept.push(word === "#ifdef USE_COLOR" ? coloured : word === "#ifndef USE_COLOR" ? !coloured : true);
    } else if (word === "#endif") kept.pop();
    else if (kept.every(Boolean)) lines.push(line.replace(/\/\/.*/, ""));
  }
  return lines.join("\n");
}

const assigned = (to: string, shader: string) =>
  [...shader.matchAll(new RegExp(`\\b${to}(?:\\.\\w+)?\\s*[*+/-]?=[^=][^;]*;`, "g"))].map((it) => it[0]);

test("three.js still has every place that Patina's own shader goes into", () => {
  const shader = dressed(metal);
  for (const ours of ["patinaShare = smoothstep", "directDiffuse *= vLit.y", "cutOpen > 0.5", "metalnessFactor *="])
    expect(shader).toContain(ours);
});

test("no light, patina or tone changes a simulation's colour", () => {
  const shader = read(dressed(metal), true);
  // Nothing but three.js's own start and the colour at each corner goes into it.
  expect(assigned("diffuseColor", shader)).toEqual(["diffuseColor = vec4( diffuse, opacity );"]);
  expect(assigned("diffuseColor", read(dressed(metal), false)).length).toBe(2);
  const [shown, cut, ...more] = assigned("outgoingLight", shader).slice(-2);
  expect(more).toEqual([]);
  // The last word on the colour: itself, and down to 0.8 of it on a side that faces away.
  expect(shown).toMatch(
    /^outgoingLight = diffuseColor\.rgb \* \(0\.8 \+ 0\.2 \* clamp\(dot\(normal, .*, 0\.0, 1\.0\)\);$/,
  );
  // After it comes only the face of a cut, which is behind the surface.
  expect(cut).toStartWith("outgoingLight = mix(cutColour");
  expect(shader).toMatch(/if \(cutOpen > 0\.5 && !gl_FrontFacing\) \{[^}]*outgoingLight = mix\(cutColour[^}]*\}/);
});

test("the last step to the screen leaves a simulation's colours alone", () => {
  const drawn: three.Material[] = [];
  const renderer = {
    setRenderTarget: () => undefined,
    clear: () => undefined,
    render: (scene: three.Scene) => drawn.push((scene.children[0] as three.Mesh).material as three.Material),
  } as unknown as three.WebGLRenderer;
  const picture = new Picture(three, renderer);
  for (const toned of [false, true]) {
    picture.toned = toned;
    picture.next(() => undefined);
    expect(drawn.at(-1)?.toneMapped).toBe(toned);
  }
  picture.stop();
});
