// The size checks for generated figures, ported from the figures prototype (proto/figures/tools/sizes.mjs), with its
// selectors renamed to the production attributes: a figure is `[data-figure]`, a drawing is `svg[data-fig-drawing]`,
// a block that hangs into the host's gutters is `[data-fig-wide]`, and nodes the checks skip on purpose carry
// `data-fig-skip`. `[data-block]`, `[data-box]` and `[data-edge]` mean what they mean in the prototype.
//
// `check` runs in the page (page.evaluate). It fails on: text running off its figure, overlapping text, clipped text,
// text under 12 px, sideways page scroll, touch targets under 40 px (touch windows; a target's hit area counts a
// ::before or ::after that reaches past it), and inside a drawing a label on a block that is not its own, a label
// spilling out of its box, or a line running through a label. `redrawLag` runs in the page and reports drawings whose
// viewBox did not follow their box in the frame the box changed.

export const CONTAINERS = [280, 320, 360, 400, 480, 560, 640, 736, 840, 880];
export const WINDOWS = [[320, 568], [360, 740], [390, 844], [430, 932], [600, 960], [768, 1024], [1024, 768], [1280, 720], [1440, 900], [1920, 1080], [2560, 1440]];
export const SWEEP = { from: 280, to: 880, step: 8 };
export const ROOT_SIZES = [15, 18, 20];
export const TEXT_SIZE_CONTAINERS = [320, 480, 736, 880];

export function check({ touch }) {
  const fails = [];
  const vis = (el) => {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === "none" || cs.visibility === "hidden" || +cs.opacity < 0.05) return false;
    }
    return true;
  };
  const SKIP = "[data-fig-skip], .sr-only";
  const scroller = (el) => {
    for (let n = el.parentElement; n && !n.hasAttribute("data-figure"); n = n.parentElement) {
      const o = getComputedStyle(n).overflowX;
      if (o === "auto" || o === "scroll") return n;
    }
    return null;
  };
  // An edge as straight runs in screen px: a line, or a path of absolute M, L and Q commands, with each Q (a corner of
  // 6 px at most) split into four runs. Each run is tested whole against each label, which finds every crossing the
  // old 1.5 px sampling found without thousands of getPointAtLength calls on a large graph. Another path: null, and
  // the caller samples it.
  const runsOf = (e, m) => {
    const screen = ([x, y]) => {
      const p = new DOMPoint(x, y).matrixTransform(m);
      return [p.x, p.y];
    };
    if (e.tagName === "line") return [[screen([+e.getAttribute("x1"), +e.getAttribute("y1")]), screen([+e.getAttribute("x2"), +e.getAttribute("y2")])]];
    const d = e.getAttribute("d") ?? "";
    if (!/^M[MLQ\d.,\s-]*$/.test(d.trim())) return null;
    const parts = d.match(/[MLQ]|-?\d*\.?\d+/g);
    const runs = [];
    let at = null;
    for (let i = 0; i < parts.length;) {
      const command = parts[i++];
      const next = (count) => parts.slice(i, (i += count)).map(Number);
      if (command === "M") at = next(2);
      else if (command === "L" && at) {
        const to = next(2);
        runs.push([at, to]);
        at = to;
      } else if (command === "Q" && at) {
        const [cx, cy, x, y] = next(4);
        let from = at;
        for (let k = 1; k <= 4; k++) {
          const t = k / 4, u = 1 - t;
          const to = [u * u * at[0] + 2 * u * t * cx + t * t * x, u * u * at[1] + 2 * u * t * cy + t * t * y];
          runs.push([from, to]);
          from = to;
        }
        at = [x, y];
      } else return null;
    }
    return runs.map(([a, b]) => [screen(a), screen(b)]);
  };
  // Whether a run from a to b passes through the inside of a box, its border excluded (Liang-Barsky clipping).
  const through = ([x0, y0], [x1, y1], { left, right, top, bottom }) => {
    let lo = 0, hi = 1;
    for (const [p, q] of [[x0 - x1, x0 - left], [x1 - x0, right - x0], [y0 - y1, y0 - top], [y1 - y0, bottom - y0]]) {
      if (p === 0) {
        if (q <= 0) return false;
      } else if (p < 0) lo = Math.max(lo, q / p);
      else hi = Math.min(hi, q / p);
    }
    return lo < hi;
  };
  const figures = [...document.querySelectorAll("[data-figure]")];
  figures.forEach((fig, index) => {
    const name = `${fig.getAttribute("data-figure")}${fig.getAttribute("data-chart") ? `:${fig.getAttribute("data-chart")}` : ""} #${index + 1}`;
    const box = fig.getBoundingClientRect();
    const say = (msg) => fails.push(`${name}: ${msg}`);
    const runs = [];
    const walker = document.createTreeWalker(fig, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.textContent.trim()) continue;
      const el = t.parentElement;
      if (el.closest(SKIP) || !vis(el)) continue;
      const cs = getComputedStyle(el);
      const fs = parseFloat(cs.fontSize);
      const label = `"${t.textContent.trim().slice(0, 22)}"`;
      if (fs < 11.95) say(`${fs}px text ${label}`);
      const sc = scroller(el), view = sc?.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(t);
      const rects = el instanceof SVGElement ? [el.getBoundingClientRect()] : [...range.getClientRects()];
      for (const r of rects) {
        if (!r.width || !r.height) continue;
        if (view && (r.right <= view.left + 1 || r.left >= view.right - 1)) continue;
        const wide = el.closest("[data-fig-wide]")?.getBoundingClientRect();
        const lim = sc ? null : wide && wide.width > box.width ? { left: Math.max(0, wide.left), right: Math.min(innerWidth, wide.right) } : box;
        if (lim && (r.left < lim.left - 0.5 || r.right > lim.right + 0.5)) say(`text runs off the figure by ${Math.round(Math.max(lim.left - r.left, r.right - lim.right))} px: ${label}`);
        runs.push({ el, r, label, sc });
      }
      for (let n = el; n && n !== fig; n = n.parentElement) {
        const o = getComputedStyle(n);
        if ((o.overflowX === "hidden" || o.overflowX === "clip" || o.textOverflow === "ellipsis") && n.clientHeight > 0 && n.scrollWidth > n.clientWidth + 1) {
          say(`text cut off: ${label}`);
          break;
        }
        if (o.overflowX === "auto" || o.overflowX === "scroll") break;
      }
    }
    for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) {
      const a = runs[i], b = runs[j];
      if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
      if (a.sc !== b.sc && (a.sc || b.sc)) continue;
      const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), hh = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (w > 1.5 && hh > 2) say(`text overlaps: ${a.label} and ${b.label}`);
    }
    if (touch) {
      const hit = (el) => {
        const r = el.getBoundingClientRect();
        let { top, bottom, left, right } = r;
        for (const pe of ["::before", "::after"]) {
          const cs = getComputedStyle(el, pe);
          if (cs.content === "none" || cs.position !== "absolute") continue;
          const [t, b, l, rr] = [cs.top, cs.bottom, cs.left, cs.right].map(parseFloat);
          if (![t, b, l, rr].every(Number.isFinite)) continue;
          top = Math.min(top, r.top + t); bottom = Math.max(bottom, r.bottom - b);
          left = Math.min(left, r.left + l); right = Math.max(right, r.right - rr);
        }
        return { width: right - left, height: bottom - top };
      };
      for (const el of fig.querySelectorAll('button, a[href], input, select, [role="button"], [tabindex]')) {
        if (el.closest(SKIP) || !vis(el) || el.disabled) continue;
        const r = hit(el);
        if (!r.width) continue;
        if (r.height < 39.5 || r.width < 39.5) say(`touch target ${Math.round(r.width)}x${Math.round(r.height)}: ${el.tagName.toLowerCase()} ${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 20)}`);
      }
    }
    for (const svg of fig.querySelectorAll("svg[data-fig-drawing]")) {
      const labels = [...svg.querySelectorAll("text")].filter((t) => t.textContent.trim() && !t.closest(SKIP) && vis(t))
        .map((t) => ({ t, r: t.getBoundingClientRect(), label: `"${t.textContent.trim().slice(0, 22)}"` })).filter((x) => x.r.width);
      for (const b of svg.querySelectorAll("[data-block]")) {
        if (!vis(b)) continue;
        const br = b.getBoundingClientRect();
        for (const { t, r, label } of labels) {
          if (b.parentElement.contains(t)) continue;
          const w = Math.min(r.right, br.right) - Math.max(r.left, br.left), hh = Math.min(r.bottom - 2, br.bottom) - Math.max(r.top + 2, br.top);
          if (w > 1 && hh > 1) say(`label on a block: ${label}`);
        }
      }
      for (const b of svg.querySelectorAll("[data-box]")) {
        if (!vis(b)) continue;
        const br = b.getBoundingClientRect();
        for (const { t, r, label } of labels) {
          if (!b.parentElement.contains(t)) continue;
          if (r.left < br.left - 1 || r.right > br.right + 1 || r.top + 2 < br.top - 1 || r.bottom - 2 > br.bottom + 1) say(`label spills out of its box: ${label}`);
        }
      }
      for (const e of svg.querySelectorAll("[data-edge]")) {
        if (!vis(e) || !e.getTotalLength) continue;
        const len = e.getTotalLength(), m = e.getScreenCTM();
        if (!len || !m) continue;
        const hitLabels = new Set();
        const inside = (x) => ({ left: x.r.left + 1, right: x.r.right - 1, top: x.r.top + 3, bottom: x.r.bottom - 2 });
        const runs = runsOf(e, m);
        if (runs) {
          for (const x of labels) if (runs.some(([a, b]) => through(a, b, inside(x)))) hitLabels.add(x.label);
        } else {
          for (let d = 0; d <= len; d += 1.5) {
            const at = e.getPointAtLength(d);
            const p = new DOMPoint(at.x, at.y).matrixTransform(m);
            for (const x of labels) if (through([p.x, p.y], [p.x, p.y], inside(x))) hitLabels.add(x.label);
          }
        }
        for (const label of hitLabels) say(`a line runs through ${label}`);
      }
    }
  });
  const de = document.documentElement;
  if (de.scrollWidth > de.clientWidth) fails.push(`page scrolls sideways (${de.scrollWidth} > ${de.clientWidth})`);
  return { figures: figures.length, fails: [...new Set(fails)] };
}

/**
 * Runs in the page. `setWidth(w)` is the caller's own host resize, applied once per frame from 880 down to 280 px in
 * 20 px steps; every drawing whose viewBox width differs from its box by more than 1 px in that frame is reported.
 */
export async function redrawLag(hostSelector) {
  const bad = new Set();
  const host = document.querySelector(hostSelector);
  for (let w = 880; w >= 280; w -= 20) {
    host.style.width = `${w}px`;
    await new Promise((resolve) => requestAnimationFrame(resolve));
    for (const svg of document.querySelectorAll("[data-figure] svg[data-fig-drawing]")) {
      const vb = svg.viewBox.baseVal;
      if (vb && vb.width && svg.clientWidth && Math.abs(vb.width - svg.clientWidth) > 1) {
        bad.add(`${svg.closest("[data-figure]").getAttribute("data-figure")}: drawing ${Math.round(vb.width)} px wide in a ${svg.clientWidth} px box at ${w}`);
      }
    }
  }
  return [...bad];
}

// Three pages the checker must fail, each with the failures it must name. A checker that passes a trap is broken, so a
// green figures-sizes run first proves it fails these.
const TRAP_STYLE = "<style>body{margin:0;font:14px/20px sans-serif}[data-figure]{width:300px;margin:20px;position:relative}</style>";
export const TRAPS = [
  {
    name: "text",
    html: `${TRAP_STYLE}<figure data-figure="trap"><p style="font-size:10px">Tiny words</p><p style="margin:0">Over</p><p style="margin:-20px 0 0">Overlap</p><div style="width:60px;overflow:hidden;white-space:nowrap">A sentence cut off by its box</div><p style="white-space:nowrap;margin-left:280px">Runs off the side</p></figure>`,
    expect: ["10px text", "text overlaps", "text cut off", "text runs off the figure"],
  },
  {
    name: "drawing",
    html: `${TRAP_STYLE}<figure data-figure="trap"><svg data-fig-drawing viewBox="0 0 300 120" width="300" height="120" style="font:12px sans-serif"><g><rect data-block x="10" y="10" width="80" height="40" fill="#888"/></g><text x="20" y="35">On a block</text><g><rect data-box x="120" y="10" width="40" height="30" fill="none" stroke="#888"/><text x="125" y="30">Spills out of it</text></g><text x="20" y="100">Crossed label</text><line data-edge x1="10" y1="96" x2="200" y2="96" stroke="#888"/></svg></figure>`,
    expect: ["label on a block", "label spills out of its box", "a line runs through"],
  },
  {
    name: "page",
    html: `${TRAP_STYLE}<figure data-figure="trap"><button style="width:24px;height:24px;font-size:12px" aria-label="Small">S</button></figure><div style="width:3000px;height:4px"></div>`,
    expect: ["touch target 24x24", "page scrolls sideways"],
    touch: true,
  },
];

/**
 * Runs in the page: the prototype's audit (proto/figures/tools/audit.mjs). Every resting text in a figure is at least
 * 12 px and at AA contrast (4.5:1, or 3:1 at 24 px, or 18.66 px bold) against what is painted behind it. A label on a
 * filled mark ([data-on-mark] groups) is measured against the mark's fill. Dimmed marks are skipped on purpose.
 */
export function audit() {
  const parse = (c) => {
    const m = c.match(/[\d.]+/g);
    if (!m) return null;
    const v = m.slice(0, 4).map(Number);
    if (c.startsWith("color(srgb")) return [v[0] * 255, v[1] * 255, v[2] * 255, v[3] ?? 1];
    return v;
  };
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const over = (fg, bg) => { const a = fg[3] ?? 1; return fg.slice(0, 3).map((v, i) => v * a + bg[i] * (1 - a)); };
  const pageBg = parse(getComputedStyle(document.body).backgroundColor);
  const bgOf = (el) => {
    const stack = [];
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      if (n instanceof SVGElement) continue;
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && (c[3] ?? 1) > 0) stack.push(c);
    }
    let bg = pageBg;
    for (const c of stack.reverse()) bg = over(c, bg);
    return bg;
  };
  const small = [], low = [];
  const texts = [...document.querySelectorAll("[data-figure] *")].filter((n) => n.tagName === "text" || n.tagName === "tspan" || (!(n instanceof SVGElement) && [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())));
  for (const n of texts) {
    const cs = getComputedStyle(n);
    const r = n.getBoundingClientRect();
    if (!r.width || cs.visibility === "hidden" || n.closest("[hidden], [data-fig-skip], .sr-only, [role=dialog]")) continue;
    let op = 1;
    for (let a = n; a && a !== document.body; a = a.parentElement) op *= +getComputedStyle(a).opacity;
    if (op < 0.95) continue;
    const fs = parseFloat(cs.fontSize);
    const name = n.closest("[data-figure]").getAttribute("data-figure");
    const label = `"${n.textContent.trim().slice(0, 24)}"`;
    if (fs < 11.95) small.push(`${name}: ${fs}px ${label}`);
    const fg = parse(n instanceof SVGElement ? cs.fill : cs.color);
    if (!fg) continue;
    let bg = bgOf(n);
    const mark = n instanceof SVGElement ? n.closest("[data-on-mark]")?.querySelector("[data-mark]") : null;
    if (mark) bg = over(parse(getComputedStyle(mark).fill), bg);
    const c = over(fg, bg);
    const a = L(c), b = L(bg);
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const large = fs >= 24 || (fs >= 18.66 && +cs.fontWeight >= 700);
    if (ratio < (large ? 3 : 4.5)) low.push(`${name}: ${ratio.toFixed(2)} ${label}`);
  }
  return { small: [...new Set(small)], low: [...new Set(low)], overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
}
