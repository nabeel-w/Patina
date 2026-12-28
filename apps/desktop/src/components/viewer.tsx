"use client";

import { Button, cn, Panel } from "@patina/ui";
import { useEffect, useRef, useState } from "react";
import type * as Three from "three";
import {
  type Axis,
  type Box,
  cameraFor,
  centreOf,
  radiusOf,
  sectionPlane,
  type Vec3,
  VIEWS,
  type ViewName,
} from "@/lib/view.ts";

/** A place on the part to look at, in mm, as a result gives it. */
export type Place = { atMm: Vec3; radiusMm: number; label: string };

export type LoadedPart = { positions: Float32Array; box: Box; cellMm?: number; fullTriangles: number };

/** What the viewer holds while the part is on screen. Kept outside React, because three.js changes it in place. */
type Scene = {
  three: typeof Three;
  renderer: Three.WebGLRenderer;
  camera: Three.PerspectiveCamera;
  controls: { target: Three.Vector3; update(): boolean; dispose(): void };
  scene: Three.Scene;
  mesh: Three.Mesh;
  plane: Three.Plane;
  marker: Three.Mesh;
  draw(): void;
  stop(): void;
};

const COLOURS = { part: "#c98a5b", background: "#12100e", marker: "#ef5b5b", cut: "#a8998a" };

/**
 * The part in 3D (#52): orbit, zoom, the standard views, a section cut, and a move to a place that a result names.
 * What it shows is only the shape, never a result. The three.js code loads only in the window, after the page.
 */
export function Viewer({
  load,
  focus,
  clearFocus,
  version,
}: {
  load: () => Promise<LoadedPart | { problem: string }>;
  focus?: Place;
  clearFocus?: () => void;
  /** Changes when the part does, so that it is fetched again. */
  version: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene | undefined>(undefined);
  const [part, setPart] = useState<LoadedPart>();
  const [problem, setProblem] = useState<string>();
  const [axis, setAxis] = useState<Axis>("z");
  const [cut, setCut] = useState(100);

  // Fetch the part, and build the scene around it, again whenever `version` says the part changed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is only the signal to fetch the part again.
  useEffect(() => {
    let current = true;
    setProblem(undefined);
    void (async () => {
      try {
        const loaded = await load();
        if (!current) return;
        if ("problem" in loaded) {
          setProblem(loaded.problem);
          setPart(undefined);
          return;
        }
        const three = await import("three");
        const { OrbitControls } = await import("three/addons/controls/OrbitControls.js");
        if (!current || !host.current) return;
        scene.current?.stop();
        scene.current = build(three, OrbitControls, host.current, loaded);
        setPart(loaded);
      } catch (error) {
        if (current) setProblem(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => {
      current = false;
    };
  }, [load, version]);

  useEffect(() => () => scene.current?.stop(), []);

  // The section cut.
  useEffect(() => {
    const it = scene.current;
    if (!it || !part) return;
    const { normal, constant } = sectionPlane(part.box, axis, cut / 100);
    it.plane.normal.set(...normal);
    it.plane.constant = constant;
    it.draw();
  }, [axis, cut, part]);

  // A place from a result: the camera turns to it and a ring marks it.
  useEffect(() => {
    const it = scene.current;
    if (!it || !part) return;
    if (!focus) {
      it.marker.visible = false;
      look(it, "isometric", centreOf(part.box), radiusOf(part.box));
      return;
    }
    const radius = Math.max(focus.radiusMm, radiusOf(part.box) / 40);
    it.marker.position.set(...focus.atMm);
    it.marker.scale.setScalar(radius);
    it.marker.visible = true;
    look(it, "isometric", focus.atMm, radius * 4);
  }, [focus, part]);

  const show = (view: ViewName) => {
    const it = scene.current;
    if (it && part) look(it, view, centreOf(part.box), radiusOf(part.box));
  };

  return (
    <Panel
      title="Part"
      className="min-h-80"
      actions={
        <div className="flex flex-wrap gap-1" role="toolbar" aria-label="Views">
          {(Object.keys(VIEWS) as ViewName[]).map((view) => (
            <Button key={view} variant="ghost" disabled={!part} onClick={() => show(view)}>
              {VIEWS[view].label}
            </Button>
          ))}
        </div>
      }
    >
      <div className="flex h-full min-h-72 flex-col gap-2">
        <div
          ref={host}
          className={cn("relative min-h-64 flex-1 overflow-hidden rounded-md bg-soot", !part && "hidden")}
          role="img"
          aria-label={part ? `The part, ${describe(part)}` : "The part"}
        />
        {problem ? (
          <p role="alert" className="text-sm text-amber">
            {problem}
          </p>
        ) : !part ? (
          <p className="text-sm text-ash">Reading the part…</p>
        ) : (
          <>
            {focus ? (
              <p role="status" className="flex flex-wrap items-center gap-2 text-sm text-bone">
                <span>
                  Showing {focus.label}, marked with a red ring, about {focus.radiusMm.toFixed(1)} mm across from its
                  middle.
                </span>
                {clearFocus ? (
                  <Button variant="ghost" onClick={clearFocus}>
                    Show the whole part
                  </Button>
                ) : null}
              </p>
            ) : null}
            <p className="text-xs text-ash">
              {describe(part)}. Drag to turn it, scroll to zoom, and right-drag to move it. It shows the shape only, not
              whether it passes.
            </p>
            <fieldset className="flex flex-wrap items-center gap-2 text-xs text-ash">
              <legend className="sr-only">Section cut</legend>
              <label htmlFor="cut-axis">Cut across</label>
              <select
                id="cut-axis"
                className="rounded-md border border-seam bg-slag px-1 py-0.5 text-bone"
                value={axis}
                onChange={(event) => setAxis(event.target.value as Axis)}
              >
                <option value="x">x</option>
                <option value="y">y</option>
                <option value="z">z</option>
              </select>
              <label htmlFor="cut-at">at</label>
              <input
                id="cut-at"
                type="range"
                min={0}
                max={100}
                value={cut}
                onChange={(event) => setCut(Number(event.target.value))}
                className="accent-rust"
              />
              <output htmlFor="cut-axis cut-at" className="font-mono text-bone">
                {cut === 100 ? "no cut" : `${sectionPlane(part.box, axis, cut / 100).atMm.toFixed(1)} mm`}
              </output>
            </fieldset>
          </>
        )}
      </div>
    </Panel>
  );
}

function describe(part: LoadedPart) {
  const size = part.box.max.map((it, index) => (it - (part.box.min[index] as number)).toFixed(1)).join(" × ");
  const triangles = Math.round(part.positions.length / 9).toLocaleString("en-GB");
  const simplified = part.cellMm
    ? `, simplified for showing from ${part.fullTriangles.toLocaleString("en-GB")} triangles to ${triangles}, with corners merged within ${part.cellMm.toFixed(2)} mm`
    : `, ${triangles} triangles`;
  return `${size} mm${simplified}`;
}

/** Moves the camera to look at `target` from a standard direction, without animation. */
function look(it: Scene, view: ViewName, target: Vec3, radius: number) {
  it.camera.position.set(...cameraFor(view, target, radius, it.camera.fov));
  it.camera.up.set(0, view === "top" ? 1 : 0, view === "top" ? 0 : 1);
  it.controls.target.set(...target);
  it.camera.near = radius / 100;
  it.camera.far = radius * 100;
  it.camera.updateProjectionMatrix();
  it.controls.update();
  it.draw();
}

function build(
  three: typeof Three,
  OrbitControls: new (camera: Three.Camera, element: HTMLElement) => Scene["controls"],
  host: HTMLDivElement,
  part: LoadedPart,
): Scene {
  const renderer = new three.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.localClippingEnabled = true;
  renderer.setClearColor(COLOURS.background);
  host.replaceChildren(renderer.domElement);
  const scene = new three.Scene();
  const camera = new three.PerspectiveCamera(35, 1, 0.1, 1000);
  camera.up.set(0, 0, 1);
  scene.add(new three.HemisphereLight("#f2e6d5", "#25201b", 1.2));
  const light = new three.DirectionalLight("#ffffff", 1.6);
  light.position.set(1, -2, 3);
  camera.add(light);
  scene.add(camera);

  const geometry = new three.BufferGeometry();
  geometry.setAttribute("position", new three.BufferAttribute(part.positions, 3));
  geometry.computeVertexNormals();
  const plane = new three.Plane(new three.Vector3(0, 0, -1), part.box.max[2]);
  const material = new three.MeshStandardMaterial({
    color: COLOURS.part,
    metalness: 0.55,
    roughness: 0.45,
    clippingPlanes: [plane],
    side: three.DoubleSide,
  });
  const mesh = new three.Mesh(geometry, material);
  scene.add(mesh);

  const marker = new three.Mesh(
    new three.SphereGeometry(1, 24, 16),
    new three.MeshBasicMaterial({ color: COLOURS.marker, wireframe: true }),
  );
  marker.visible = false;
  scene.add(marker);

  const controls = new OrbitControls(camera, renderer.domElement);
  const draw = () => renderer.render(scene, camera);
  (controls as unknown as { addEventListener(type: string, listener: () => void): void }).addEventListener(
    "change",
    draw,
  );
  const fit = () => {
    const { clientWidth, clientHeight } = host;
    if (!clientWidth || !clientHeight) return;
    renderer.setSize(clientWidth, clientHeight);
    camera.aspect = clientWidth / clientHeight;
    camera.updateProjectionMatrix();
    draw();
  };
  const resize = new ResizeObserver(fit);
  resize.observe(host);
  const it: Scene = {
    three,
    renderer,
    camera,
    controls,
    scene,
    mesh,
    plane,
    marker,
    draw,
    stop() {
      resize.disconnect();
      controls.dispose();
      geometry.dispose();
      material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
  fit();
  look(it, "isometric", centreOf(part.box), radiusOf(part.box));
  return it;
}
