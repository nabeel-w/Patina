// The part's own additions to three.js's shader for metal (#276). They change its light and colour, never its shape.

/** three.js's own shader for a metal, with the patina, the light that reaches each place, a simulation's colours and the face of a cut. */
export function dressed(fragmentShader: string): string {
  return `
uniform float patina;
uniform float partLow;
uniform float partHigh;
uniform vec3 verdigris;
varying vec3 vPart;
varying vec2 vLit;
uniform float cutOpen;
uniform vec3 cutColour;
uniform vec3 cutInk;
uniform vec4 cutPlane;
uniform vec3 cutAlong;
uniform float cutApart;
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
${fragmentShader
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
    "#include <aomap_fragment>",
    // How much of the lamp and of the room is seen from here. Light in a corner has met the metal before, and takes more
    // of its colour each time, so dark places are warmer rather than black.
    `reflectedLight.directDiffuse *= vLit.y;
reflectedLight.directSpecular *= vLit.y;
vec3 own = material.specularColor;
vec3 room = max(vec3(vLit.x), ((vLit.x * (2.0404 * own - 0.3324) + (-4.7951 * own + 0.6417)) * vLit.x + (2.7552 * own + 0.6903)) * vLit.x);
reflectedLight.indirectDiffuse *= room;
reflectedLight.indirectSpecular *= room;`,
  )
  .replace(
    "#include <opaque_fragment>",
    // A colour that stands for a value stays as it is on the scale, whatever the lamps do. Sides that face away are only
    // a little darker, so that the shape still shows.
    `#ifdef USE_COLOR
outgoingLight = diffuseColor.rgb * (0.8 + 0.2 * clamp(dot(normal, normalize(vec3(0.25, 0.6, 0.75))), 0.0, 1.0));
#endif
// The part's surface has nothing inside, so a cut would show a hollow shell. Where the back of a surface is the first
// thing behind the cut, the part is solid in the cut, and its face is drawn with the slanted lines of an engineering drawing.
vec3 sight = vPart - cameraPosition;
float toCut = -(dot(cutPlane.xyz, cameraPosition) + cutPlane.w) / dot(cutPlane.xyz, sight);
float slant = dot(cameraPosition + sight * toCut, cutAlong) / cutApart;
float slantPixel = max(fwidth(slant), 1e-6);
if (cutOpen > 0.5 && !gl_FrontFacing) {
  float ink = clamp(1.3 - abs(fract(slant) - 0.5) / slantPixel, 0.0, 1.0) * clamp(1.6 - slantPixel * 4.0, 0.0, 1.0);
  outgoingLight = mix(cutColour * 0.42, cutInk, ink * 0.55);
}
#include <opaque_fragment>`,
  )
  .replace(
    "#include <metalnessmap_fragment>",
    // Verdigris is a crust, not a metal, so it is dull where it lies thick.
    "#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - 0.85 * patinaShare;\nroughnessFactor = mix(roughnessFactor, 0.72, patinaShare);",
  )}`;
}
