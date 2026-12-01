import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { cn } from "./utils";

test("cn keeps a type token next to a text color", () => {
  for (const size of ["text-prose", "text-field", "text-code", "text-meta", "text-h1", "text-h6", "text-2xs"]) {
    for (const color of ["text-foreground", "text-muted-foreground", "text-destructive"]) {
      assert.equal(cn(size, color), `${size} ${color}`);
      assert.equal(cn(color, size), `${color} ${size}`);
    }
  }
});

test("cn lets a later type token replace an earlier size", () => {
  assert.equal(cn("text-sm", "text-field"), "text-field");
  assert.equal(cn("text-prose", "text-meta"), "text-meta");
  assert.equal(cn("text-meta", "text-sm"), "text-sm");
});

test("cn treats font-reply as a font family and the width tokens as max widths", () => {
  assert.equal(cn("font-sans", "font-reply"), "font-reply");
  assert.equal(cn("font-reply", "font-medium"), "font-reply font-medium");
  assert.equal(cn("max-w-page", "max-w-chat"), "max-w-chat");
  assert.equal(cn("max-w-chat", "w-full"), "max-w-chat w-full");
});

test("no type token shares a name with a color token", () => {
  const css = fs.readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
  const names = (prefix: string) => new Set([...css.matchAll(new RegExp(`--${prefix}-([a-z0-9-]+?)(?:--[a-z-]+)?:`, "g"))].map((match) => match[1]));
  const colors = names("color");
  // Tailwind resolves text-<name> to the color when both exist, so the size never applies.
  assert.deepEqual([...names("text")].filter((name) => colors.has(name)), []);
});

test("cn keeps the focus ring width next to the ring color", () => {
  assert.equal(cn("outline-none focus-visible:ring-focus focus-visible:ring-ring/50"), "outline-none focus-visible:ring-focus focus-visible:ring-ring/50");
  assert.equal(cn("ring-focus", "ring-ring/50"), "ring-focus ring-ring/50");
});

test("cn lets a later ring width or ring color replace an earlier one", () => {
  assert.equal(cn("ring-focus", "ring-2"), "ring-2");
  assert.equal(cn("ring-2", "ring-focus"), "ring-focus");
  assert.equal(cn("ring-ring/50", "ring-destructive"), "ring-destructive");
});
