import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DESKTOP_QUERY } from "./use-desktop";

// The phone step is one value: --breakpoint-md. md: reads it, DESKTOP_QUERY repeats it for script, and every media
// query for the phone layout in globals.css reads it through theme(), so none can disagree at another root text size.
const CSS = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

test("DESKTOP_QUERY is the --breakpoint-md token", () => {
  const token = /--breakpoint-md:\s*([\d.]+rem);/.exec(CSS)?.[1];
  assert.equal(DESKTOP_QUERY, `(min-width: ${token})`);
});

test("no media query in globals.css ends the phone layout at a pixel width", () => {
  const pixel = CSS.split("\n").filter((line) => /@media[^{]*\bwidth\s*(<=|<|>=|>)\s*\d+(\.\d+)?px/.test(line));
  assert.deepEqual(pixel, []);
});
