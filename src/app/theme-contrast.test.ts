import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DomainTile } from "@/components/tools/search-results";
import { contrast, GLOBALS_CSS_PATH, hex, Tokens, type Rgba, type Theme } from "@/lib/css-tokens";
import { domainTile } from "@/lib/tools/domain-tile";

// Contrast of the token pairs the interface draws, computed from src/app/globals.css for each theme and accent. The
// values come from the prototype (proto/core/tokens.css); a pair that fails goes back to the prototype, not into a
// token. Status colors other than the error color never color running text in Light, so they are held to 3:1 as marks.

const tokens = new Tokens();
const THEMES: Theme[] = ["dark", "dim", "light"];
const ACCENTS = ["pear", "cobalt", "ink"];
const SURFACES = ["--bg-page", "--bg-sidebar", "--bg-raised", "--bg-sunken"];

function failures(theme: Theme, accent: string, foregrounds: string[], surfaces: string[], minimum: number) {
  return foregrounds.flatMap((fg) =>
    surfaces.flatMap((surface) => {
      const ratio = contrast(tokens.on(fg, surface, theme, accent), tokens.color(`var(${surface})`, theme, accent));
      return ratio < minimum ? [`${theme}/${accent}: ${fg} on ${surface} is ${ratio.toFixed(2)}, needs ${minimum}`] : [];
    }),
  );
}

for (const theme of THEMES) {
  for (const accent of ACCENTS) {
    test(`${theme}/${accent}: the three inks read at 4.5:1 on every surface`, () => {
      assert.deepEqual(failures(theme, accent, ["--ink", "--ink-2", "--ink-3"], SURFACES, 4.5), []);
    });

    test(`${theme}/${accent}: the accent reads at 4.5:1 on the page and raised surfaces, and text on it at 4.5:1`, () => {
      assert.deepEqual(
        [...failures(theme, accent, ["--accent"], ["--bg-page", "--bg-raised"], 4.5), ...failures(theme, accent, ["--ink-on-accent"], ["--accent"], 4.5)],
        [],
      );
    });
  }

  test(`${theme}: the error color reads as text at 4.5:1, and warning and success read as marks at 3:1, on every surface`, () => {
    assert.deepEqual(
      [...failures(theme, "pear", ["--status-error"], SURFACES, 4.5), ...failures(theme, "pear", ["--status-warning", "--status-success"], SURFACES, 3)],
      [],
    );
  });

  test(`${theme}: code colors read on the code surface`, () => {
    assert.deepEqual(
      [...failures(theme, "pear", ["--syn-keyword", "--syn-string", "--syn-number", "--syn-function"], ["--bg-sunken"], 4.5), ...failures(theme, "pear", ["--syn-comment"], ["--bg-sunken"], 3)],
      [],
    );
  });

  test(`${theme}: a search tile's letter reads at 4.5:1 on its fill, for every tone`, () => {
    const urls = new Map<number, string>();
    for (let index = 0; urls.size < 5; index += 1) urls.set(domainTile(`https://site${index}.example/`).tone, `https://site${index}.example/`);
    const problems = [...urls.values()].flatMap((url) => {
      const html = renderToStaticMarkup(createElement(DomainTile, { url }));
      const tile = /--tile:var\((--[\w-]+)\)/.exec(html)?.[1];
      assert.match(tile ?? "", /^--data-[1-5]$/, `the tile sets --tile to a data token: ${html}`);
      const classes = /class="([^"]*)"/.exec(html)?.[1].split(" ") ?? [];
      const arbitrary = (prefix: string) => classes.find((name) => name.startsWith(`${prefix}-[`))?.slice(prefix.length + 2, -1).replaceAll("_", " ");
      const [fill, letter] = [arbitrary("bg"), arbitrary("text")];
      assert.ok(fill && letter, `the tile names a fill and a letter color in ${classes.join(" ")}`);
      const read = (expression: string) => tokens.color(expression.replaceAll("var(--tile)", `var(${tile})`), theme);
      const ratio = contrast(read(letter), read(fill));
      return ratio < 4.5 ? [`${theme}: ${tile} letter on its fill is ${ratio.toFixed(2)}, needs 4.5`] : [];
    });
    assert.deepEqual(problems, []);
  });
}

for (const theme of ["dark", "dim"] as const) {
  test(`${theme}: each data hue stands out at 3:1 as a mark on every surface`, () => {
    assert.deepEqual(failures(theme, "pear", ["--data-1", "--data-2", "--data-3", "--data-4", "--data-5"], SURFACES, 3), []);
  });
}

for (const theme of THEMES) {
  test(`${theme}: each data edge stands out at 3:1 as a stroke or border where figures sit`, () => {
    assert.deepEqual(failures(theme, "pear", ["--data-1-edge", "--data-2-edge", "--data-3-edge", "--data-4-edge"], ["--bg-page", "--bg-raised"], 3), []);
  });
}

test("the theme-color meta matches the page color of each theme", async () => {
  const { themeColorFor } = await import("@/lib/appearance");
  for (const theme of THEMES) assert.equal(themeColorFor(theme), hex(tokens.color("var(--bg-page)", theme)), theme);
});

test("an accent changes --accent and nothing in data or syntax", () => {
  const same = (name: string, theme: Theme) => new Set(ACCENTS.map((accent) => tokens.color(`var(${name})`, theme, accent).join())).size;
  for (const theme of THEMES) {
    assert.equal(same("--accent", theme), ACCENTS.length, `${theme}: each accent has its own --accent`);
    for (const name of ["--data-1", "--data-2", "--data-3", "--data-4", "--data-5", "--syn-keyword", "--syn-string", "--syn-number", "--bg-page", "--ink"]) {
      assert.equal(same(name, theme), 1, `${theme}: ${name} follows the accent`);
    }
  }
});

test("the resolver composites a translucent mix over a surface", () => {
  const line: Rgba = tokens.on("--line", "--bg-page", "dark");
  const page = tokens.color("var(--bg-page)", "dark");
  assert.ok(line.slice(0, 3).every((channel, i) => channel > page[i]), `the dark hairline is lighter than the page: ${line} over ${page}`);
});

// The segmented thumb's edge is what makes the checked item stand out at 3:1 (WCAG 1.4.11). The color right beside it is
// the track (ink at 6% over the host surface), and the host surface is the page or the raised surface that cards,
// popovers, dialogs and sheets share. The edge reads at 3:1 against the surface and against the track composited over
// it, and stays within 3.6:1 on the hardest pair so it is the quietest line that passes. The thumb draws no second ring.
const SEG_SURFACES = ["--bg-page", "--bg-raised"];
for (const theme of THEMES) {
  test(`${theme}: the segmented thumb's edge reads at 3:1 on every surface and its track, and at most 3.6:1 on the hardest`, () => {
    // The model-picker check reads the computed border color as rgb(); a color-mix() serializes as color(srgb ...).
    assert.match(tokens.raw("--seg-thumb-edge", theme) ?? "", /^(light-dark\()?#[0-9a-f]{6}(, #[0-9a-f]{6}\))?$/i);
    const edge = tokens.color("var(--seg-thumb-edge)", theme);
    const pairs = SEG_SURFACES.flatMap((surface) => [
      { name: surface, ratio: contrast(edge, tokens.color(`var(${surface})`, theme)) },
      { name: `--seg-track on ${surface}`, ratio: contrast(edge, tokens.on("--seg-track", surface, theme)) },
    ]);
    const read = pairs.map(({ name, ratio }) => `${name} ${ratio.toFixed(2)}`).join(", ");
    const hardest = Math.min(...pairs.map(({ ratio }) => ratio));
    assert.ok(hardest >= 3, `${theme}: the edge reads ${read}, needs at least 3 on each`);
    assert.ok(hardest <= 3.6, `${theme}: the edge reads ${hardest.toFixed(2)} on the hardest pair (${read}), at most 3.6 keeps it quiet`);
  });
}

test("the segmented thumb takes its edge from the token and adds no ring to its shadow", () => {
  const css = fs.readFileSync(GLOBALS_CSS_PATH, "utf8");
  const thumb = /^ {2}\[data-slot="toggle-group-thumb"\] \{([^}]*)\}/m.exec(css)?.[1] ?? "";
  assert.match(thumb, /border:\s*0.5px solid var\(--seg-thumb-edge\)/);
  const shadows = [...css.matchAll(/--seg-thumb-shadow:\s*([^;]*);/g)].map((match) => match[1]);
  assert.ok(shadows.length >= 2, "the dark set and the light set each define the thumb shadow");
  for (const shadow of shadows) assert.doesNotMatch(shadow, /0 0 0 0\.5px/, `a second ring doubles the edge: ${shadow}`);
});
