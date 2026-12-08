// The slice 24a token rename, as pure rules over source text. Every key is an old spelling that no rule outputs, so a
// second run changes nothing. `rewriteSource` reads string literals, the static parts of template literals, CSS
// `@apply` bodies and `var(--...)` references; it never reads identifiers or comments. A class built from parts, or one
// that touches `${}`, is reported as unmapped and left as it is.

const COLOR_PREFIXES = ["bg", "text", "border", "border-t", "border-r", "border-b", "border-l", "border-x", "border-y", "ring", "outline", "fill", "stroke", "decoration", "from", "via", "to", "divide", "placeholder", "caret", "accent", "shadow"];
const RENAMED_COLORS = { sun: "brand", "surface-raised": "card", "surface-sunken": "sunken", canvas: "sunken", positive: "success", negative: "destructive" };
const RENAMED_UTILITIES = { "ease-orbit": "ease-out", num: "tabular-nums", "font-serif": "font-reply", "text-accent-foreground": "text-foreground" };
const UNMAPPED_COLORS = new Set(["info", "ring"]);
const RENAMED_VARIABLES = {
  background: "bg-page",
  foreground: "ink",
  card: "bg-raised",
  popover: "bg-raised",
  border: "line",
  "border-strong": "line-strong",
  "muted-foreground": "ink-2",
  "surface-sunken": "bg-sunken",
  canvas: "bg-sunken",
  "surface-raised": "bg-raised",
  sun: "accent",
  positive: "status-success",
  negative: "status-error",
  "font-geist-sans": "font-schibsted",
  "font-geist-mono": "font-commit-mono",
  "font-source-serif": "font-newsreader",
  "syntax-keyword": "syn-keyword",
  "syntax-string": "syn-string",
  "syntax-number": "syn-number",
  "syntax-function": "syn-function",
  "syntax-comment": "syn-comment",
  "syntax-punctuation": "ink-2",
  "syntax-operator": "ink-2",
  "syntax-builtin": "syn-function",
  "syntax-class": "syn-function",
  ...Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`chart-${n}`, `data-${n}`])),
};
const UNMAPPED_VARIABLE = /^(ring|info|orbit-[\w-]+|hairline-[\w-]+)$/;
const HOVER = /^(hover|group-hover|peer-hover|group-hover\/[\w-]+|peer-hover\/[\w-]+)$/;
const FOCUS_RING_VARIANT = /^(focus-visible|has-focus-visible|focus|group-focus-visible)$/;
const BORDER_WIDTH = /^border(-[trblxyse])?(-\d+|-\[[^\]]+\])?$/;

/** Splits a class token into its variants, an important mark, the utility and an opacity suffix. */
export function parseToken(token) {
  let depth = 0;
  let last = 0;
  for (let i = 0; i < token.length; i += 1) {
    const char = token[i];
    if (char === "[" || char === "(") depth += 1;
    else if (char === "]" || char === ")") depth -= 1;
    else if (char === ":" && depth === 0) last = i + 1;
  }
  const variants = token.slice(0, last);
  let rest = token.slice(last);
  const important = rest.startsWith("!") ? "!" : rest.endsWith("!") ? "!" : "";
  rest = rest.replace(/^!|!$/g, "");
  // An opacity is the part after the last slash outside brackets and parentheses: `/50`, `/[35%]`, `/(--o)`.
  let slash = -1;
  depth = 0;
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "[" || rest[i] === "(") depth += 1;
    else if (rest[i] === "]" || rest[i] === ")") depth -= 1;
    else if (rest[i] === "/" && depth === 0) slash = i;
  }
  const opacity = slash > 0 && /^\/(?:[\w.%-]+|\[[^\]]+\]|\([^)]+\))$/.test(rest.slice(slash)) ? rest.slice(slash) : "";
  const utility = opacity ? rest.slice(0, -opacity.length) : rest;
  return { variants, important, utility, opacity, chain: variants.split(":").filter(Boolean) };
}

const build = ({ variants, important, utility, opacity }) => `${variants}${important}${utility}${opacity}`;

function colorParts(utility) {
  for (const prefix of [...COLOR_PREFIXES].sort((a, b) => b.length - a.length)) {
    if (utility.startsWith(`${prefix}-`)) return { prefix, name: utility.slice(prefix.length + 1) };
  }
  return null;
}

/** Rewrites one class list. `edges` marks a side that touches `${}`, where a token is only a fragment. */
export function rewriteClasses(text, report, edges = { start: false, end: false }) {
  const pieces = text.split(/(\s+)/);
  const tokens = pieces.map((piece, index) => (index % 2 === 0 && piece ? { index, raw: piece, ...parseToken(piece) } : null)).filter(Boolean);
  if (!tokens.length) return text;
  const fragment = (token) => (edges.start && !/^\s/.test(text) && token === tokens[0]) || (edges.end && !/\s$/.test(text) && token === tokens.at(-1));
  const out = new Map(tokens.map((token) => [token.index, token.raw]));
  const count = (name) => report.counts.set(name, (report.counts.get(name) ?? 0) + 1);

  // Focus rings: a `ring-focus` and `ring-ring/N` pair under one focus variant goes, with a bare outline-none, a
  // border-ring and the ring's inset, which becomes an inside outline.
  const ringVariants = new Set(tokens.filter((token) => !fragment(token) && token.utility === "ring-focus" && token.chain.length && FOCUS_RING_VARIANT.test(token.chain.at(-1))).map((token) => token.variants));
  const pairs = [...ringVariants].filter((variants) => tokens.some((token) => token.variants === variants && token.utility === "ring-ring" && !fragment(token)));
  let removedRing = false;
  for (const variants of pairs) {
    for (const token of tokens) {
      if (token.variants !== variants || fragment(token)) continue;
      if (token.utility === "ring-focus" || token.utility === "ring-ring") {
        out.set(token.index, "");
        count(token.utility);
        removedRing = true;
      } else if (token.utility === "border-ring") {
        out.set(token.index, "");
        count("border-ring");
      } else if (token.utility === "ring-inset") {
        out.set(token.index, `${variants}outline-offset-[-2px]`);
        count("ring-inset");
      }
    }
  }
  if (removedRing) {
    for (const token of tokens) {
      if ((token.utility === "outline-none" || token.utility === "outline-hidden") && (!token.variants || pairs.includes(token.variants))) out.set(token.index, "");
      else if (token.variants === "focus-visible:" && token.utility === "border-ring") {
        out.set(token.index, "");
        count("border-ring");
      } else if (token.chain.at(-1) === "aria-invalid" && token.utility === "ring-focus") {
        out.set(token.index, "");
        count("ring-focus");
      } else if (token.chain.at(-1) === "aria-invalid" && token.utility === "ring-destructive") {
        out.set(token.index, ["outline-2", "outline-offset-2", "outline-destructive"].map((utility) => `${token.variants}${utility}`).join(" "));
        count("ring-destructive");
      }
    }
  }

  const hasBorder = tokens.some((token) => !token.variants && BORDER_WIDTH.test(token.utility));
  let addedBorder = false;
  for (const token of tokens) {
    if (out.get(token.index) !== token.raw) continue;
    const { utility } = token;
    const color = colorParts(utility);
    if (fragment(token)) {
      const key = color && (color.name === "accent" || Object.hasOwn(RENAMED_COLORS, color.name) || UNMAPPED_COLORS.has(color.name));
      const partial = /^(bg|text|border|ring|outline|fill|stroke|decoration)-$/.test(utility);
      if (key || partial || Object.hasOwn(RENAMED_UTILITIES, utility) || utility === "shadow-card" || utility === "ring-focus") report.unmapped.push(`${token.raw}\${`);
      continue;
    }
    if (/^(bg|text|border|ring|outline|fill|stroke|decoration)-$/.test(utility) && !token.opacity) {
      report.unmapped.push(token.raw);
      continue;
    }
    const arbitrary = color && /^\[var\(--(accent|sun)\)\]$/.exec(color.name);
    if (arbitrary) {
      // The old hover fill was --accent and the old brand was --sun; the new --accent is the brand, so an exact arbitrary
      // value moves to the utility that means what it meant. No rule outputs `[var(--accent)]`, so a second run finds none.
      if (arbitrary[1] === "sun") {
        count(`${color.prefix}-[var(--sun)]`);
        out.set(token.index, build({ ...token, utility: `${color.prefix}-brand` }));
      } else if (color.prefix === "bg") {
        count("bg-[var(--accent)]");
        out.set(token.index, build({ ...token, utility: token.chain.some((variant) => HOVER.test(variant)) ? "bg-fill-hover" : "bg-fill-selected" }));
      } else report.unmapped.push(token.raw);
    } else if (utility === "bg-accent") {
      count("bg-accent");
      out.set(token.index, build({ ...token, utility: token.chain.some((variant) => HOVER.test(variant)) ? "bg-fill-hover" : "bg-fill-selected" }));
    } else if (Object.hasOwn(RENAMED_UTILITIES, utility)) {
      count(utility);
      out.set(token.index, build({ ...token, utility: RENAMED_UTILITIES[utility] }));
    } else if (utility === "shadow-card") {
      count("shadow-card");
      if (!hasBorder && !addedBorder && !token.variants) {
        out.set(token.index, "border");
        addedBorder = true;
        report.addedBorders += 1;
      } else out.set(token.index, "");
    } else if (color && Object.hasOwn(RENAMED_COLORS, color.name)) {
      count(`${color.prefix}-${color.name}`);
      out.set(token.index, build({ ...token, utility: `${color.prefix}-${RENAMED_COLORS[color.name]}` }));
    } else if (color && (UNMAPPED_COLORS.has(color.name) || (color.prefix === "ring" && /^\d+$/.test(color.name) && tokens.some((other) => other.utility === "ring-ring")))) {
      report.unmapped.push(token.raw);
    } else if (utility === "ring-focus") {
      report.unmapped.push(token.raw);
    }
  }
  const rebuilt = pieces.map((piece, index) => (out.has(index) ? out.get(index) : piece));
  // Join the kept tokens with the whitespace that followed each, and drop the space a removed token leaves.
  let result = "";
  for (let i = 0; i < rebuilt.length; i += 2) {
    const token = rebuilt[i];
    const space = rebuilt[i + 1] ?? "";
    if (token === "" && pieces[i] !== "") {
      if (result === "" && i + 2 >= rebuilt.length) result += space;
      continue;
    }
    result += token + space;
  }
  if (pieces[0] === "" || /^\s/.test(text)) result = (/^\s+/.exec(text)?.[0] ?? "") + result.replace(/^\s+/, "");
  if (!/\s$/.test(text)) result = result.replace(/\s+$/, "");
  else result = result.replace(/\s+$/, /\s+$/.exec(text)[0]);
  return result;
}

/** Renames `var(--old)` references; reports the ones with no single new name. */
export function rewriteVariables(text, report) {
  return text.replace(/var\(--([\w-]+)/g, (match, name) => {
    if (Object.hasOwn(RENAMED_VARIABLES, name)) {
      report.counts.set(`var(--${name})`, (report.counts.get(`var(--${name})`) ?? 0) + 1);
      return `var(--${RENAMED_VARIABLES[name]}`;
    }
    if (UNMAPPED_VARIABLE.test(name)) report.unmapped.push(`var(--${name})`);
    return match;
  });
}

// The string literals and template parts of a JS or TS source, skipping comments and regular expressions.
function* stringParts(source) {
  let i = 0;
  let last = "";
  // `<` and `>` are left out: in JSX they end a tag, so `</span>` is not a regular expression.
  const regexAllowed = () => last === "" || /[(,=:[!&|?{};+\-*%~^]$/.test(last) || /\b(return|typeof|case|do|else|in|of|void|yield|await)$/.test(last);
  function* template(start) {
    let j = start + 1;
    let from = j;
    let edgeStart = false;
    while (j < source.length) {
      if (source[j] === "\\") j += 2;
      else if (source[j] === "`") {
        yield { from, to: j, edges: { start: edgeStart, end: false } };
        return j + 1;
      } else if (source[j] === "$" && source[j + 1] === "{") {
        yield { from, to: j, edges: { start: edgeStart, end: true } };
        j = yield* code(j + 2, true);
        from = j;
        edgeStart = true;
      } else j += 1;
    }
    return j;
  }
  function* code(start, nested) {
    let depth = 0;
    let j = start;
    while (j < source.length) {
      const char = source[j];
      if (char === "/" && source[j + 1] === "/") {
        const end = source.indexOf("\n", j);
        j = end < 0 ? source.length : end;
      } else if (char === "/" && source[j + 1] === "*") {
        const end = source.indexOf("*/", j + 2);
        j = end < 0 ? source.length : end + 2;
      } else if (char === '"' || char === "'") {
        let k = j + 1;
        while (k < source.length && source[k] !== char && source[k] !== "\n") k += source[k] === "\\" ? 2 : 1;
        yield { from: j + 1, to: k, edges: { start: false, end: false } };
        j = k + 1;
        last = "a";
      } else if (char === "`") {
        j = yield* template(j);
        last = "a";
      } else if (char === "/" && regexAllowed()) {
        let k = j + 1;
        let inClass = false;
        while (k < source.length && source[k] !== "\n") {
          if (source[k] === "\\") k += 2;
          else if (source[k] === "[") (inClass = true), (k += 1);
          else if (source[k] === "]") (inClass = false), (k += 1);
          else if (source[k] === "/" && !inClass) break;
          else k += 1;
        }
        j = k + 1;
        last = "a";
      } else {
        if (nested && char === "{") depth += 1;
        if (nested && char === "}") {
          if (depth === 0) return j + 1;
          depth -= 1;
        }
        if (!/\s/.test(char)) last = (last + char).slice(-8);
        j += 1;
      }
    }
    return j;
  }
  yield* code(0, false);
}

// Bare words that are classes on their own. A string is a class list when at least half its words look like classes
// (a hyphen, colon, bracket or slash, or one of these), or it is one word. "Type num to continue" is a sentence.
const BARE_CLASSES = new Set(["flex", "grid", "block", "inline", "hidden", "contents", "relative", "absolute", "fixed", "sticky", "static", "border", "rounded", "shadow", "truncate", "uppercase", "lowercase", "capitalize", "italic", "underline", "transition", "container", "group", "peer", "ring", "outline", "resize", "grow", "shrink", "visible", "invisible", "isolate", "antialiased", "num", "grayscale", "blur", "filter", "table", "inset", "touch"]);
function readsAsClasses(text, edges) {
  if (edges.start || edges.end) return true;
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return true;
  const classy = words.filter((word) => /[-:[\]/]/.test(word) || BARE_CLASSES.has(word));
  return classy.length * 2 >= words.length && !words.some((word) => /[.,;!?]$/.test(word));
}

export function rewriteSource(source, kind) {
  const report = { counts: new Map(), unmapped: [], addedBorders: 0 };
  const unmapped = [];
  const lineAt = (index) => source.slice(0, index).split("\n").length;
  const edits = [];
  const visit = (from, to, edges, classes) => {
    const before = report.unmapped.length;
    const text = source.slice(from, to);
    const rewritten = rewriteVariables(classes && (kind === "css" || readsAsClasses(text, edges)) ? rewriteClasses(text, report, edges) : text, report);
    for (const token of report.unmapped.slice(before)) unmapped.push({ line: lineAt(from), token });
    if (rewritten !== text) edits.push({ from, to, text: rewritten });
  };
  if (kind === "css") {
    for (const match of source.matchAll(/@apply([^;]*);/g)) visit(match.index + 6, match.index + 6 + match[1].length, { start: false, end: false }, true);
    const applied = edits.map((edit) => [edit.from, edit.to]);
    for (const match of source.matchAll(/var\(--[\w-]+/g)) {
      if (applied.some(([from, to]) => match.index >= from && match.index < to)) continue;
      visit(match.index, match.index + match[0].length, null, false);
    }
  } else {
    for (const part of stringParts(source)) visit(part.from, part.to, part.edges, true);
  }
  let text = source;
  for (const edit of edits.sort((a, b) => b.from - a.from)) text = text.slice(0, edit.from) + edit.text + text.slice(edit.to);
  return { text, unmapped: unmapped.sort((a, b) => a.line - b.line), counts: Object.fromEntries(report.counts), addedBorders: report.addedBorders };
}
