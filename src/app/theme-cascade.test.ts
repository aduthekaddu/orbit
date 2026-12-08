import assert from "node:assert/strict";
import test from "node:test";
import { LIGHT_SET, Tokens } from "@/lib/css-tokens";

// One rule picks the scheme a page paints with. `:root` holds the dark values; the light set is
// `:root[data-theme="light"]` plus `:root[data-theme="system"]` under a light OS. Colors that differ are `light-dark()`
// pairs, so the scheme alone decides them; what cannot be a color sits in both light-set blocks, which must agree.

const tokens = new Tokens();
const DIM_ROLES = ["--bg-page", "--bg-sidebar", "--bg-raised", "--bg-sunken", "--scrim", "--ink-2", "--ink-3"];
// The segmented thumb's edge is a plain color, not a mix: the model-picker scenario reads it from the computed style as
// rgb(), which a color-mix() does not serialize to. Dim is lighter than Dark, so it needs its own value for 3:1.
const DIM_EXTRA = ["--seg-thumb-edge"];

test("the two light-set blocks declare the same properties with the same values", () => {
  const [themed, system] = LIGHT_SET.map((path) => tokens.block(...path));
  assert.ok(themed.size > 0, `no ${LIGHT_SET[0].join(" ")} block`);
  assert.ok(system.size > 0, `no ${LIGHT_SET[1].join(" > ")} block`);
  assert.deepEqual(Object.fromEntries([...system].sort()), Object.fromEntries([...themed].sort()));
});

test("the light set holds the scheme, the floating shadows and the text smoothing", () => {
  const light = tokens.block(...LIGHT_SET[0]);
  for (const name of ["color-scheme", "--shadow-float", "--shadow-tooltip", "--seg-thumb-shadow", "--smoothing"]) assert.ok(light.has(name), `the light set has no ${name}`);
  assert.equal(light.get("color-scheme"), "light");
  assert.equal(light.get("--smoothing"), "auto");
  const root = tokens.block(":root");
  assert.equal(root.get("color-scheme"), "dark");
  assert.equal(root.get("--smoothing"), "antialiased");
  for (const name of ["--shadow-float", "--shadow-tooltip", "--seg-thumb-shadow"]) assert.ok(root.has(name), `:root has no dark ${name}`);
});

test("no color is set in the light set: colors follow the scheme through light-dark()", () => {
  const light = tokens.block(...LIGHT_SET[0]);
  const colors = [...light.keys()].filter((name) => /^--(bg-|ink|line|fill-|accent|status-|data-|syn-|switch-|seg-track|seg-thumb$|scrim)/.test(name));
  assert.deepEqual(colors, []);
});

test("Dim overrides exactly the seven surface and ink roles, and the segmented thumb's edge", () => {
  const dim = tokens.block(':root[data-theme="dim"]');
  assert.deepEqual([...dim.keys()].sort(), [...DIM_ROLES, ...DIM_EXTRA].sort());
});

test("the mixes that read a surface differ between Dark and Dim", () => {
  for (const name of ["--seg-thumb", "--switch-knob-off", "--accent-press"]) {
    const [dark, dim] = (["dark", "dim"] as const).map((theme) => tokens.color(`var(${name})`, theme).map((channel) => Math.round(channel)).join());
    assert.notEqual(dark, dim, `${name} is the same in Dark and Dim`);
  }
});
