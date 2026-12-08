/**
 * Copy image: a figure's drawing as a PNG on the clipboard. The drawing is copied into a plain tree of SVG nodes with
 * their computed styles, written as markup by `svgMarkup`, which keeps only drawing tags and attributes and writes every
 * text and value escaped, so no model text can become markup, a link or a script. The interface font is embedded as a
 * data URL so the image draws in Orbit's face.
 */
import { requestBytes } from "@/lib/request-json";

/** A drawing node, its text and elements in source order: `1<tspan>,</tspan>234` stays 1,234. */
export type SvgNode = { tag: string; attrs: Record<string, string>; children: (SvgNode | string)[] };

const SVG_NS = "http://www.w3.org/2000/svg";
const TAGS = new Set(["svg", "g", "path", "line", "rect", "circle", "text", "tspan", "defs", "pattern", "style"]);
const ATTRS = new Set([
  "x", "y", "x1", "x2", "y1", "y2", "cx", "cy", "r", "rx", "ry", "d", "dx", "dy", "width", "height", "viewBox",
  "transform", "style", "fill", "stroke", "id", "patternUnits", "patternTransform", "aria-label",
]);

const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeValue = (text: string) => escapeText(text).replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** A computed `url("<this page>#id")` is a reference to the document itself; it is written as `url(#id)`. */
export function localFragments(css: string, page: string): string {
  const here = new URL(page);
  here.hash = "";
  return css.replace(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi, (whole, _quote, target: string) => {
    try {
      const url = new URL(target, page);
      const hash = url.hash;
      url.hash = "";
      return hash.length > 1 && url.href === here.href ? `url(${hash})` : whole;
    } catch {
      return whole;
    }
  });
}

const LEAVES = /url\(\s*["']?(?!#)/i;

function write(node: SvgNode, root: boolean): string {
  if (!TAGS.has(node.tag)) return "";
  const attrs = Object.entries(node.attrs)
    .map(([name, value]) => [name, name === "style" ? value.split(";").filter((declaration) => !LEAVES.test(declaration)).join(";") : value] as const)
    .filter(([name, value]) => ATTRS.has(name) && !/^\s*(javascript|data):/i.test(value) && !LEAVES.test(value))
    .map(([name, value]) => ` ${name}="${escapeValue(value)}"`)
    .join("");
  const ns = root ? ` xmlns="${SVG_NS}"` : "";
  const inner = node.children.map((child) => (typeof child === "string" ? escapeText(child) : write(child, false))).join("");
  return `<${node.tag}${ns}${attrs}>${inner}</${node.tag}>`;
}

/** An SVG document from a tree, keeping only drawing tags and attributes, with every text and value escaped. */
export function svgMarkup(root: SvgNode): string {
  return root.tag === "svg" ? write(root, true) : "";
}

const STYLE_PROPS = [
  "fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-linecap", "stroke-linejoin",
  "opacity", "font-family", "font-size", "font-weight", "font-variant-numeric", "letter-spacing", "text-anchor",
  "dominant-baseline", "visibility", "display", "paint-order", "transform", "transform-origin", "translate",
];

/** Copies an SVG element into a tree with each node's computed style written inline. */
function treeOf(element: Element): SvgNode {
  const style = getComputedStyle(element);
  const css = STYLE_PROPS.map((name) => [name, style.getPropertyValue(name)] as const)
    .filter(([name, value]) => value && !(value === "none" && (name === "transform" || name === "translate")))
    .map(([name, value]) => `${name}:${localFragments(value, location.href)}`)
    .join(";");
  const attrs: Record<string, string> = {};
  for (const { name, value } of element.attributes) if (ATTRS.has(name) && name !== "style") attrs[name] = value;
  attrs.style = css;
  const tag = element.localName;
  const holdsText = tag === "text" || tag === "tspan";
  const children = [...element.childNodes].flatMap((node): (SvgNode | string)[] => {
    if (node.nodeType === Node.ELEMENT_NODE) return [treeOf(node as Element)];
    return holdsText && node.nodeType === Node.TEXT_NODE ? [node.textContent ?? ""] : [];
  });
  return { tag, attrs, children };
}

let font: Promise<string | null> | null = null;

/** The interface face as a data URL, from the @font-face rule the page itself loaded, or null. */
async function interfaceFont(family: string): Promise<string | null> {
  font ??= (async () => {
    const wanted = family.split(",")[0].trim().replace(/^["']|["']$/g, "");
    for (const sheet of document.styleSheets) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const rule of rules) {
        if (!(rule instanceof CSSFontFaceRule)) continue;
        if (rule.style.getPropertyValue("font-family").replace(/["']/g, "").trim() !== wanted) continue;
        const style = rule.style.getPropertyValue("font-style");
        if (style && style !== "normal") continue;
        const src = /url\(["']?([^"')]+\.woff2)["']?\)/.exec(rule.style.getPropertyValue("src"))?.[1];
        // A face's url is relative to its stylesheet (next/font writes ../media/...), not to the page.
        const url = src ? new URL(src, sheet.href ?? location.href) : null;
        if (!url || url.origin !== location.origin) continue;
        // A face that cannot be read leaves no data URL, and the copy then says Not copied.
        return new Promise<string | null>((resolve) => {
          void requestBytes(url.href, {
            onOk: (file) => {
              const bytes = new Uint8Array(file);
              let binary = "";
              for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
              resolve(`data:font/woff2;base64,${btoa(binary)}`);
            },
            onFailed: () => resolve(null),
          });
        });
      }
    }
    return null;
  })().catch(() => null);
  const face = await font;
  // A face that could not be read is asked for again on the next copy.
  if (face === null) font = null;
  return face;
}

/** The figure's drawing area, its title and its drawings as a PNG at twice the size on screen. */
export async function figurePng(figure: HTMLElement): Promise<Blob> {
  for (const animation of figure.getAnimations({ subtree: true })) {
    try {
      animation.finish();
    } catch {
      // An endless animation has no end to finish at.
    }
  }
  const area = figure.querySelector<HTMLElement>("[data-fig-copy]") ?? figure;
  const box = area.getBoundingClientRect();
  const title = figure.querySelector<HTMLElement>("[data-fig-title]");
  const family = getComputedStyle(figure).fontFamily;
  const fontUrl = await interfaceFont(family);
  if (!fontUrl) throw new Error("The interface font could not be embedded");
  await document.fonts.ready;
  const scale = 2;
  const titleHeight = title?.textContent ? 34 : 0;
  const width = Math.ceil(box.width);
  const height = Math.ceil(box.height) + titleHeight + 8;
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No canvas");
  context.scale(scale, scale);
  context.fillStyle = getComputedStyle(document.body).backgroundColor;
  context.fillRect(0, 0, width, height);
  if (title?.textContent) {
    context.fillStyle = getComputedStyle(title).color;
    context.font = `600 14px ${family}`;
    context.textBaseline = "alphabetic";
    context.fillText(title.textContent, Math.max(0, title.getBoundingClientRect().left - box.left), 20);
  }
  for (const svg of area.querySelectorAll<SVGSVGElement>("svg[data-fig-drawing]")) {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const tree = treeOf(svg);
    tree.attrs.width = String(rect.width);
    tree.attrs.height = String(rect.height);
    tree.children.unshift({ tag: "style", attrs: {}, children: [`@font-face{font-family:${family.split(",")[0]};src:url(${fontUrl}) format("woff2");font-weight:100 900;}`] });
    const image = new Image();
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup(tree))}`;
    await image.decode();
    context.drawImage(image, rect.left - box.left, rect.top - box.top + titleHeight, rect.width, rect.height);
  }
  // HTML text laid over a drawing (end labels, segment rows): drawn as canvas text at its place.
  context.textBaseline = "top";
  for (const node of area.querySelectorAll<HTMLElement>("[data-snap]")) {
    if (node.closest("svg")) continue;
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    if (!rect.width || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
    if (node.dataset.snap === "swatch") {
      context.fillStyle = style.backgroundColor;
      context.fillRect(rect.left - box.left, rect.top - box.top + titleHeight, rect.width, rect.height);
      continue;
    }
    context.fillStyle = style.color;
    context.font = `${style.fontWeight} ${style.fontSize} ${family}`;
    const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.3;
    context.fillText(node.textContent ?? "", rect.left - box.left, rect.top - box.top + titleHeight + (line - parseFloat(style.fontSize)) / 2);
  }
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No image"))), "image/png"));
}

/** Puts the figure's PNG on the clipboard. The write starts at once, inside the click, as Safari requires. */
export async function copyFigureImage(figure: HTMLElement) {
  await navigator.clipboard.write([new ClipboardItem({ "image/png": figurePng(figure) })]);
}
