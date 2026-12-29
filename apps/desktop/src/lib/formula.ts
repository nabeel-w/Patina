// Simple formulas from a model, such as $\sigma = \frac{F}{A}$, as plain text. Patina draws no formulas, so what it
// doesn't know stays as it was written.

const SIGNS: Record<string, string> = {
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  Delta: "Δ",
  epsilon: "ε",
  varepsilon: "ε",
  eta: "η",
  theta: "θ",
  kappa: "κ",
  lambda: "λ",
  mu: "μ",
  nu: "ν",
  pi: "π",
  rho: "ρ",
  sigma: "σ",
  Sigma: "Σ",
  tau: "τ",
  phi: "φ",
  omega: "ω",
  Omega: "Ω",
  cdot: "·",
  times: "×",
  pm: "±",
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  neq: "≠",
  approx: "≈",
  sim: "∼",
  propto: "∝",
  infty: "∞",
  circ: "°",
  degree: "°",
  to: "→",
  rightarrow: "→",
  Rightarrow: "⇒",
  implies: "⇒",
  quad: " ",
  qquad: "  ",
  sum: "Σ",
  int: "∫",
  max: "max",
  min: "min",
  sin: "sin",
  cos: "cos",
  tan: "tan",
};
const pairs = (from: string, to: string): Record<string, string> => {
  const signs = [...to];
  return Object.fromEntries([...from].map((it, at) => [it, signs[at] ?? it]));
};
const UP = pairs("0123456789+-n", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻ⁿ");
const DOWN = pairs("0123456789", "₀₁₂₃₄₅₆₇₈₉");

const raise = (text: string, table: Record<string, string>, mark: string) =>
  [...text].every((it) => Object.hasOwn(table, it))
    ? [...text].map((it) => table[it]).join("")
    : `${mark}${text.length > 1 ? `(${text})` : text}`;
/** Brackets round anything longer than one name or number, so that a fraction keeps its meaning on one line. */
const whole = (text: string) => (/^[\p{L}\p{N}.₀-₉⁰¹²³⁴-⁹]+$/u.test(text) ? text : `(${text})`);

export function formulaText(source: string): string {
  let text = source.trim().replace(/\\(?:left|right|displaystyle|,|;|!|:)(?![A-Za-z])/g, "");
  // From the inside out, because one group can hold another.
  for (let turn = 0; turn < 8; turn++) {
    const before = text;
    text = text
      .replace(/\\(?:text|mathrm|mathbf|operatorname|mathit)\{([^{}]*)\}/g, "$1")
      .replace(/\\(?:d|t)?frac\{([^{}]*)\}\{([^{}]*)\}/g, (_, a: string, b: string) => `${whole(a)}/${whole(b)}`)
      .replace(/\\sqrt\{([^{}]*)\}/g, (_, a: string) => `√${whole(a)}`)
      .replace(/\^\{([^{}\\]*)\}/g, (_, a: string) => raise(a, UP, "^"))
      .replace(/_\{([^{}\\]*)\}/g, (_, a: string) => raise(a, DOWN, "_"))
      .replace(/\\([A-Za-z]+)/g, (all, name: string) => (Object.hasOwn(SIGNS, name) ? (SIGNS[name] as string) : all));
    if (text === before) break;
  }
  return text
    .replace(/\^([0-9n])/g, (_, a: string) => raise(a, UP, "^"))
    .replace(/_([0-9])/g, (_, a: string) => raise(a, DOWN, "_"))
    .replace(/\^°/g, "°")
    .replace(/\\([%$&#_{}])/g, "$1")
    .replace(/ {2,}/g, " ");
}
