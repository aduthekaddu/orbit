// Turns a computed CSS color into [r, g, b, a]: channels 0 to 255, alpha 0 to 1, rounded to 2 and 3 decimals.
// A canvas stores 8-bit premultiplied channels, so a color at 9% alpha would come back several units off; parsing the
// serialized color keeps full precision. Chromium serializes resolved colors in these forms.

const round = (value, places) => Math.round(value * 10 ** places) / 10 ** places;
const encode = (linear) => (linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055);
const clamp = (value) => Math.min(1, Math.max(0, value));

function numbers(body) {
  const [channels, alpha] = body.split("/").map((part) => part.trim());
  const parts = channels.split(/[\s,]+/).filter(Boolean);
  return { parts, alpha: alpha === undefined ? (parts.length === 4 ? parts.pop() : "1") : alpha };
}

const unit = (value, scale = 1) => (value.endsWith("%") ? (parseFloat(value) / 100) * scale : parseFloat(value));

function oklabToSrgb(l, a, b) {
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ].map((channel) => clamp(encode(channel)));
}

export function parseColor(text) {
  const value = String(text).trim().toLowerCase();
  if (value === "transparent") return [0, 0, 0, 0];
  const match = /^([a-z-]+)\((.*)\)$/.exec(value);
  if (!match) throw new Error(`unknown color form: ${text}`);
  const [, fn, inner] = match;
  let rgb;
  let alphaText;
  if (fn === "rgb" || fn === "rgba") {
    const { parts, alpha } = numbers(inner);
    rgb = parts.map((part) => unit(part, 255) / 255);
    alphaText = alpha;
  } else if (fn === "color") {
    const [space, ...rest] = inner.split(/\s+/);
    const { parts, alpha } = numbers(rest.join(" "));
    const channels = parts.map((part) => unit(part));
    if (space === "srgb") rgb = channels;
    else if (space === "srgb-linear") rgb = channels.map((channel) => clamp(encode(channel)));
    else throw new Error(`unknown color space: ${text}`);
    alphaText = alpha;
  } else if (fn === "oklab" || fn === "oklch") {
    const { parts, alpha } = numbers(inner);
    const l = unit(parts[0]);
    let [a, b] = [unit(parts[1], 0.4), unit(parts[2], 0.4)];
    if (fn === "oklch") {
      const hue = (parseFloat(parts[2]) * Math.PI) / 180;
      [a, b] = [a * Math.cos(hue), a * Math.sin(hue)];
    }
    rgb = oklabToSrgb(l, a, b);
    alphaText = alpha;
  } else {
    throw new Error(`unknown color function: ${text}`);
  }
  const alpha = unit(alphaText);
  return [...rgb.map((channel) => round(clamp(channel) * 255, 2)), round(alpha, 3)];
}

// The color a person sees: `top` composited over an opaque `under`, as [r, g, b] on 0 to 255.
export function composite(top, under) {
  const [r, g, b, a] = top;
  return [r, g, b].map((channel, i) => channel * a + under[i] * (1 - a));
}

export function luminance([r, g, b]) {
  const linear = (channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// `cubic-bezier(a, b, c, d)` to four numbers, `linear(...)` to its stop list, keywords to their cubic-bezier.
const KEYWORDS = { ease: [0.25, 0.1, 0.25, 1], linear: [0, 0, 1, 1], "ease-in": [0.42, 0, 1, 1], "ease-out": [0, 0, 0.58, 1], "ease-in-out": [0.42, 0, 0.58, 1] };
export function parseEasing(text) {
  const value = String(text).trim();
  if (KEYWORDS[value]) return { kind: "cubic-bezier", points: KEYWORDS[value] };
  const match = /^(cubic-bezier|linear)\((.*)\)$/.exec(value);
  if (!match) throw new Error(`unknown easing: ${text}`);
  const points = match[2].split(",").map((part) => parseFloat(part.trim()));
  return { kind: match[1], points };
}

export const ms = (text) => (String(text).endsWith("ms") ? parseFloat(text) : parseFloat(text) * 1000);

// Splits a comma list at the top level, so commas inside a function stay.
export function splitTop(text) {
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") depth -= 1;
    else if (i === text.length || (text[i] === "," && depth === 0)) {
      parts.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  return parts.filter(Boolean);
}

// A computed box-shadow to its layers, each with px offsets and an [r, g, b, a] color.
export function parseShadow(text) {
  if (text === "none") return [];
  return splitTop(text).map((layer) => {
    const color = /^((?:[a-z-]+\([^)]*\))|transparent)/.exec(layer)?.[1];
    const rest = layer.slice(color.length).trim();
    const inset = /\binset\b/.test(rest);
    const [x, y, blur, spread] = rest.replace("inset", "").trim().split(/\s+/).map(parseFloat);
    return { inset, x, y, blur, spread, color: parseColor(color) };
  });
}
