// The two things to play with on the first page. Without JavaScript they stay hidden, and the page says the same in words.
import { judge, LEAST, levels, STEP } from "./strip.js";

const WORDS = { pass: ["✓", "Pass"], fail: ["✕", "Fail"], inconclusive: ["?", "Inconclusive"] };
const KINDS = { pass: "pass", fail: "fail", inconclusive: "doubt" };
const svg = (name, attributes, parent) => {
  const it = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) it.setAttribute(key, value);
  parent.append(it);
  return it;
};
const round = (value, digits) => value.toFixed(digits);

/* The strip */
const game = document.querySelector("#strip");
if (game) {
  const find = (name) => game.querySelector(`[data-is="${name}"]`);
  const material = JSON.parse(game.dataset.material);
  const drawing = find("drawing");
  const [wide, thick] = [find("width"), find("thick")];
  const PIECES = 36;
  const back = svg("g", {}, drawing);
  const strip = svg("g", { class: "strip" }, drawing);
  const front = svg("g", {}, drawing);
  svg("path", { class: "wall", d: "M20 20 62 2V250L20 268Z" }, back);
  const faces = Array.from({ length: PIECES }, (_, index) => {
    // Patina starts in spots and never covers all of it, as in the app.
    const spot = (index * 7919) % 13;
    const style = `--wait:${spot * 70}ms`;
    const bare = (at) => (spot === at || spot === at + 5 ? " bare" : "");
    return {
      top: svg("path", { class: `top${bare(4)}`, style }, strip),
      side: svg("path", { class: `side${bare(2)}`, style }, strip),
    };
  });
  const end = svg("path", { class: "end" }, strip);
  const load = svg("g", { class: "load" }, front);
  svg("path", { d: "M0 0V22", class: "rope" }, load);
  svg("path", { d: "M-9 22H9L17 54H-17Z", class: "weight" }, load);
  const force = svg("text", { x: 0, y: 44 }, load);

  let at = 0;
  const draw = () => {
    const level = levels[at];
    const size = { width: Number(wide.value), thick: Number(thick.value) };
    const result = judge(level, material, size.width, size.thick);
    find("width-value").textContent = `${size.width} mm`;
    find("thick-value").textContent = `${round(size.thick, 1)} mm`;

    const scale = level.lengthMm > 90 ? 2.9 : 4.4;
    const [x0, y0] = [40, 96];
    const long = level.lengthMm * scale;
    const high = size.thick * scale;
    const deep = [size.width * scale * 0.55, -size.width * scale * 0.24];
    // Ten times the real bend, until that would leave the picture.
    const drop = 95 * Math.tanh((result.moveMm * 10 * scale) / 95);
    const bend = (share) => (drop * share * share * (3 - share)) / 2;
    const point = (x, y) => `${round(x, 1)} ${round(y, 1)}`;
    faces.forEach(({ top, side }, index) => {
      const [a, b] = [index / PIECES, (index + 1) / PIECES];
      const [xa, xb, ya, yb] = [x0 + a * long, x0 + b * long + 0.4, y0 + bend(a), y0 + bend(b)];
      top.setAttribute(
        "d",
        `M${point(xa, ya)}L${point(xb, yb)}L${point(xb + deep[0], yb + deep[1])}L${point(xa + deep[0], ya + deep[1])}Z`,
      );
      side.setAttribute("d", `M${point(xa, ya)}L${point(xb, yb)}L${point(xb, yb + high)}L${point(xa, ya + high)}Z`);
    });
    const [xe, ye] = [x0 + long, y0 + drop];
    end.setAttribute(
      "d",
      `M${point(xe, ye)}L${point(xe + deep[0], ye + deep[1])}L${point(xe + deep[0], ye + deep[1] + high)}L${point(xe, ye + high)}Z`,
    );
    load.setAttribute("transform", `translate(${point(xe + deep[0] / 2, ye + high + deep[1] / 2)})`);

    const { limits } = level;
    const show = (name, value, limit) => {
      const [icon, word] = WORDS[result.outcomes[name]];
      const row = find(name);
      row.querySelector(".badge").className = `badge ${KINDS[result.outcomes[name]]}`;
      row.querySelector(".badge").textContent = `${icon} ${word}`;
      row.querySelector(".value").textContent = value;
      row.querySelector(".limit").textContent = limit;
    };
    show("mass", `${round(result.massG, 1)} g`, `at most ${limits.massG} g`);
    show("move", `${round(result.moveMm, 2)} mm`, `at most ${limits.moveMm} mm`);
    show("safety", round(result.safety, 1), `at least ${limits.safety}`);

    strip.classList.toggle("passed", result.passed);
    const count = Object.values(result.outcomes).filter((it) => it === "pass").length;
    const isClose = !Object.values(result.outcomes).includes("fail");
    say(result.passed ? `3 of 3 passed. ${level.done}` : `${count} of 3 passed. ${isClose ? "So close! A simulated limit needs 10% to spare." : level.hint}`, result.passed);
  };
  const say = (words, isDone) => {
    const last = at === levels.length - 1;
    if (find("says").textContent !== words) find("says").textContent = words;
    find("next").hidden = !isDone;
    find("next").textContent = last ? "Start again" : "Next part";
    find("give-up").hidden = isDone;
  };
  const start = (index) => {
    at = index;
    const level = levels[at];
    find("title").textContent = `${at + 1} of ${levels.length}: ${level.title}`;
    find("story").textContent = level.story;
    force.textContent = `${level.forceN} N`;
    for (const [input, name] of [
      [wide, "width"],
      [thick, "thick"],
    ]) {
      input.min = LEAST[name];
      input.max = level.most[name];
      input.step = STEP[name];
      input.value = level.start[name];
    }
    draw();
  };
  wide.addEventListener("input", draw);
  thick.addEventListener("input", draw);
  find("next").addEventListener("click", () => {
    start((at + 1) % levels.length);
    find("title").focus();
  });
  find("give-up").addEventListener("click", () => {
    const level = levels[at];
    say(level.solvable ? `This one can be done. ${level.hint}` : level.done, !level.solvable);
  });
  start(0);
  game.hidden = false;
}

/* The hole */
const hole = document.querySelector("#hole");
if (hole) {
  const find = (name) => hole.querySelector(`[data-is="${name}"]`);
  const rows = JSON.parse(hole.dataset.rows);
  const canvas = find("drawing");
  const slider = find("size");
  const STOPS = JSON.parse(hole.dataset.colours);
  const colour = (share) => {
    const place = Math.min(0.9999, Math.max(0, share)) * (STOPS.length - 1);
    const low = Math.floor(place);
    const mix = STOPS[low].map((it, index) => it + (STOPS[low + 1][index] - it) * (place - low));
    return `rgb(${mix.map(Math.round).join(" ")})`;
  };
  /** Von Mises stress beside a small hole in a plate that is pulled sideways, as a share of its highest (Kirsch, 1898). */
  const stress = (x, y) => {
    const near = Math.min(1, 1 / (x * x + y * y));
    const turn = 2 * Math.atan2(y, x);
    const out = (1 - near) / 2 + ((1 - 4 * near + 3 * near * near) / 2) * Math.cos(turn);
    const round = (1 + near) / 2 - ((1 + 3 * near * near) / 2) * Math.cos(turn);
    const shear = (-(1 + 2 * near - 3 * near * near) / 2) * Math.sin(turn);
    return Math.sqrt(out * out - out * round + round * round + 3 * shear * shear) / 3;
  };
  const draw = () => {
    const row = rows[Number(slider.value)];
    const pen = canvas.getContext("2d");
    const side = canvas.width;
    const across = row.voxels * 2;
    const voxel = side / across;
    pen.clearRect(0, 0, side, side);
    for (let i = 0; i < across; i++)
      for (let j = 0; j < across; j++) {
        // From the middle of the hole, in radii of the hole.
        const [x, y] = [((i + 0.5) / across - 0.5) * 4, ((j + 0.5) / across - 0.5) * 4];
        if (x * x + y * y < 1) continue;
        pen.fillStyle = colour(stress(x, y));
        const gap = voxel > 12 ? 2 : voxel > 7 ? 1 : 0;
        pen.fillRect(Math.round(i * voxel), Math.round(j * voxel), Math.ceil(voxel) - gap, Math.ceil(voxel) - gap);
      }
    const isTrusted = row.apart <= 10;
    find("voxels").textContent = `${row.voxels} across the hole`;
    find("off").textContent = row.off;
    find("apart").textContent = `${row.apart}%`;
    const badge = find("trust");
    badge.className = `badge ${isTrusted ? "" : "doubt"}`;
    badge.textContent = isTrusted ? "Can be trusted" : "? Inconclusive";
    find("says").textContent = isTrusted
      ? "The two sizes agree within 10%. Now Patina may hold the number against your limit."
      : "The two sizes are more than 10% apart, so Patina won't decide with this number.";
    slider.setAttribute("aria-valuetext", `${row.voxels} voxels across the hole`);
  };
  slider.max = rows.length - 1;
  slider.addEventListener("input", draw);
  draw();
  hole.hidden = false;
}
