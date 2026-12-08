import fs from "node:fs";
import path from "node:path";

// Reads the custom properties in src/app/globals.css and resolves a color token the way the browser does for one
// theme and accent: the block overrides, `light-dark()` by the theme's scheme, `var()`, and `color-mix()` in srgb or
// oklab with premultiplied alpha. The token tests use it, so they read the same file the app ships.

export type Theme = "dark" | "dim" | "light";
export type Rgba = [number, number, number, number];

export type CssNode = { prelude: string; declarations: Map<string, string>; children: CssNode[] };

export const GLOBALS_CSS_PATH = path.join(process.cwd(), "src/app/globals.css");
/** The figure tokens, which globals.css imports. */
export const FIGURE_TOKENS_CSS_PATH = path.join(process.cwd(), "src/app/figure-tokens.css");

export function parseCss(css: string): CssNode {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const add = (node: CssNode, segment: string) => {
    const match = /^\s*([\w-]+)\s*:\s*([\s\S]+?)\s*$/.exec(segment);
    if (match && !segment.trim().startsWith("@")) node.declarations.set(match[1], match[2].replace(/\s+/g, " "));
  };
  const walk = (start: number, prelude: string): [CssNode, number] => {
    const node: CssNode = { prelude, declarations: new Map(), children: [] };
    let segment = "";
    let i = start;
    while (i < text.length) {
      const char = text[i];
      if (char === "{") {
        const [child, next] = walk(i + 1, segment.trim().replace(/\s+/g, " "));
        node.children.push(child);
        segment = "";
        i = next;
      } else if (char === "}") {
        add(node, segment);
        return [node, i + 1];
      } else if (char === ";") {
        add(node, segment);
        segment = "";
        i += 1;
      } else {
        segment += char;
        i += 1;
      }
    }
    add(node, segment);
    return [node, i];
  };
  return walk(0, "")[0];
}

/** The node reached by following each prelude in turn from the top level, or undefined. */
export function findBlock(root: CssNode, ...preludes: string[]): CssNode | undefined {
  let node: CssNode | undefined = root;
  for (const prelude of preludes) node = node?.children.find((child) => child.prelude === prelude);
  return node;
}

export const LIGHT_SET = [[':root[data-theme="light"]'], ["@media (prefers-color-scheme: light)", ':root[data-theme="system"]']] as const;

export function splitArgs(inner: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of inner) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      args.push(current.trim());
      current = "";
    } else current += char;
  }
  args.push(current.trim());
  return args;
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

function toOklab([r, g, b]: number[]): number[] {
  const [lr, lg, lb] = [r, g, b].map((c) => toLinear(c / 255));
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function fromOklab([lightness, a, b]: number[]): number[] {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return linear.map((c) => Math.min(1, Math.max(0, fromLinear(c))) * 255);
}

export class Tokens {
  readonly root: CssNode;

  constructor(css = [GLOBALS_CSS_PATH, FIGURE_TOKENS_CSS_PATH].map((file) => fs.readFileSync(file, "utf8")).join("\n")) {
    this.root = parseCss(css);
  }

  /** The declarations of every block at this path, in source order, so an imported file's `:root` adds to the first. */
  block(...preludes: string[]): Map<string, string> {
    let nodes: CssNode[] = [this.root];
    for (const prelude of preludes) nodes = nodes.flatMap((node) => node.children.filter((child) => child.prelude === prelude));
    return new Map(nodes.flatMap((node) => [...node.declarations]));
  }

  /** The declared text of a custom property after the theme and accent overrides, or undefined. */
  raw(name: string, theme: Theme, accent = "pear"): string | undefined {
    const layers = [this.block(":root")];
    if (theme === "dim") layers.push(this.block(':root[data-theme="dim"]'));
    if (theme === "light") layers.push(this.block(...LIGHT_SET[0]));
    layers.push(this.block(`:root[data-accent="${accent}"]`));
    let value: string | undefined;
    for (const layer of layers) if (layer.has(name)) value = layer.get(name);
    return value;
  }

  color(expression: string, theme: Theme, accent = "pear", seen: string[] = []): Rgba {
    const value = expression.trim();
    const reference = /^var\((--[\w-]+)\)$/.exec(value);
    if (reference) {
      const name = reference[1];
      if (seen.includes(name)) throw new Error(`cycle through ${name}`);
      const raw = this.raw(name, theme, accent);
      if (raw === undefined) throw new Error(`no ${name} in globals.css`);
      return this.color(raw, theme, accent, [...seen, name]);
    }
    const lightDark = /^light-dark\(([\s\S]*)\)$/.exec(value);
    if (lightDark) {
      const [light, dark] = splitArgs(lightDark[1]);
      return this.color(theme === "light" ? light : dark, theme, accent, seen);
    }
    if (value === "transparent") return [0, 0, 0, 0];
    if (value === "white") return [255, 255, 255, 1];
    const hex = /^#([0-9a-f]{6})$/i.exec(value);
    if (hex) return [0, 2, 4].map((at) => parseInt(hex[1].slice(at, at + 2), 16)).concat(1) as Rgba;
    const rgb = /^rgba?\(([^)]*)\)$/.exec(value);
    if (rgb) {
      const [channels, alpha = "1"] = rgb[1].split("/").map((part) => part.trim());
      const [r, g, b] = channels.split(/[\s,]+/).map(Number);
      return [r, g, b, alpha.endsWith("%") ? parseFloat(alpha) / 100 : Number(alpha)];
    }
    const mix = /^color-mix\(in (srgb|oklab),([\s\S]*)\)$/.exec(value);
    if (mix) return this.mix(mix[1] as "srgb" | "oklab", splitArgs(mix[2]), theme, accent, seen);
    throw new Error(`cannot read the color ${value} (${seen.join(" > ")})`);
  }

  private mix(space: "srgb" | "oklab", args: string[], theme: Theme, accent: string, seen: string[]): Rgba {
    const parts = args.map((arg) => {
      const share = /^([\s\S]*?)\s+(\d+(?:\.\d+)?)%$/.exec(arg);
      return share ? { color: this.color(share[1], theme, accent, seen), share: Number(share[2]) / 100 } : { color: this.color(arg, theme, accent, seen), share: undefined };
    });
    const [p1, p2] = [parts[0].share ?? 1 - (parts[1].share ?? 0.5), parts[1].share ?? 1 - (parts[0].share ?? 0.5)];
    const total = p1 + p2;
    const [w1, w2] = [p1 / total, p2 / total];
    const scale = Math.min(1, total);
    const [c1, c2] = [parts[0].color, parts[1].color];
    const a = c1[3] * w1 + c2[3] * w2;
    if (a === 0) return [0, 0, 0, 0];
    const channels = (color: Rgba) => (space === "oklab" ? toOklab(color) : color.slice(0, 3));
    const premixed = channels(c1).map((value, i) => (value * c1[3] * w1 + channels(c2)[i] * c2[3] * w2) / a);
    const rgb = space === "oklab" ? fromOklab(premixed) : premixed;
    return [rgb[0], rgb[1], rgb[2], a * scale];
  }

  /** A token as the color a person sees on an opaque surface token. */
  on(name: string, surface: string, theme: Theme, accent = "pear"): Rgba {
    const top = this.color(`var(${name})`, theme, accent);
    const under = this.color(`var(${surface})`, theme, accent);
    if (under[3] !== 1) throw new Error(`${surface} is not opaque in ${theme}`);
    return [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1) as Rgba;
  }
}

export function contrast(a: Rgba, b: Rgba): number {
  const luminance = ([r, g, b]: Rgba) => 0.2126 * toLinear(r / 255) + 0.7152 * toLinear(g / 255) + 0.0722 * toLinear(b / 255);
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export const hex = (color: Rgba) => `#${color.slice(0, 3).map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
