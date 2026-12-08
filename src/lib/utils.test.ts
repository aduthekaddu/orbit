import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { cn } from "./utils";

// cn() runs tailwind-merge, which drops a class it reads as a duplicate of a later one. Every custom type, weight,
// family, curve and color token must keep its own group, or a caller's class silently replaces it.

const SIZES = ["text-person", "text-activity", "text-cell", "text-title", "text-wordmark", "text-prose", "text-field", "text-code", "text-meta", "text-h1", "text-h6", "text-2xs", "text-dialog", "text-confirm"];
const COLORS = ["text-foreground", "text-muted-foreground", "text-tertiary", "text-destructive", "text-brand", "text-on-brand"];
const WEIGHTS = ["font-ui", "font-ui-strong", "font-label", "font-read", "font-read-bold", "font-heading", "font-title"];

test("cn keeps a type token next to a text color, in both orders", () => {
  for (const size of SIZES) {
    for (const color of COLORS) {
      assert.equal(cn(size, color), `${size} ${color}`);
      assert.equal(cn(color, size), `${color} ${size}`);
    }
  }
});

test("cn lets a later type token replace an earlier size", () => {
  assert.equal(cn("text-sm", "text-person"), "text-person");
  assert.equal(cn("text-prose", "text-meta"), "text-meta");
  assert.equal(cn("text-cell", "text-sm"), "text-sm");
  assert.equal(cn("text-title", "text-wordmark"), "text-wordmark");
});

test("cn reads the tertiary ink as a color, not a size", () => {
  assert.equal(cn("text-muted-foreground", "text-tertiary"), "text-tertiary");
  assert.equal(cn("text-meta", "text-tertiary"), "text-meta text-tertiary");
});

test("cn keeps a weight token next to the reply family, and a later weight replaces it", () => {
  for (const weight of WEIGHTS) {
    assert.equal(cn(weight, "font-reply"), `${weight} font-reply`);
    assert.equal(cn("font-reply", weight), `font-reply ${weight}`);
    assert.equal(cn(weight, "font-medium"), "font-medium");
    assert.equal(cn("font-medium", weight), weight);
  }
  assert.equal(cn("font-ui", "font-ui-strong"), "font-ui-strong");
});

test("cn treats font-reply as a family and the width tokens as max widths", () => {
  assert.equal(cn("font-sans", "font-reply"), "font-reply");
  assert.equal(cn("font-reply", "font-mono"), "font-mono");
  assert.equal(cn("max-w-page", "max-w-chat"), "max-w-chat");
  assert.equal(cn("max-w-chat", "max-w-figure"), "max-w-figure");
  assert.equal(cn("max-w-chat", "w-full"), "max-w-chat w-full");
});

test("cn lets a later duration and curve replace earlier ones", () => {
  assert.equal(cn("duration-200", "duration-(--dur-3)"), "duration-(--dur-3)");
  assert.equal(cn("duration-(--dur-2)", "duration-(--dur-4)"), "duration-(--dur-4)");
  assert.equal(cn("ease-out", "ease-out-strong"), "ease-out-strong");
  for (const curve of ["ease-move", "ease-standard", "ease-pop", "ease-snap"]) assert.equal(cn("ease-out", curve), curve);
  assert.equal(cn("ease-out-strong", "duration-(--dur-3)"), "ease-out-strong duration-(--dur-3)");
});

test("cn reads transition-press as a transition, so a later one replaces it and it replaces an earlier one", () => {
  assert.equal(cn("transition-press", "transition-none"), "transition-none");
  assert.equal(cn("transition-colors", "transition-press"), "transition-press");
  assert.equal(cn("transition-press", "duration-(--dur-3)"), "transition-press duration-(--dur-3)");
});

test("cn lets a later fill or brand color replace an earlier background", () => {
  assert.equal(cn("bg-fill-hover", "bg-fill-selected"), "bg-fill-selected");
  assert.equal(cn("bg-card", "bg-brand"), "bg-brand");
  assert.equal(cn("hover:bg-fill-hover", "hover:bg-fill-press"), "hover:bg-fill-press");
});

test("a caller's class, passed last, wins for size, color, weight, family, width and duration", () => {
  const base = "text-person text-muted-foreground font-ui font-sans max-w-chat duration-(--dur-2)";
  assert.equal(cn(base, "text-cell"), "text-muted-foreground font-ui font-sans max-w-chat duration-(--dur-2) text-cell");
  assert.equal(cn(base, "text-foreground"), "text-person font-ui font-sans max-w-chat duration-(--dur-2) text-foreground");
  assert.equal(cn(base, "font-heading"), "text-person text-muted-foreground font-sans max-w-chat duration-(--dur-2) font-heading");
  assert.equal(cn(base, "font-reply"), "text-person text-muted-foreground font-ui max-w-chat duration-(--dur-2) font-reply");
  assert.equal(cn(base, "max-w-figure"), "text-person text-muted-foreground font-ui font-sans duration-(--dur-2) max-w-figure");
  assert.equal(cn(base, "duration-(--dur-5)"), "text-person text-muted-foreground font-ui font-sans max-w-chat duration-(--dur-5)");
});

test("no type token shares a name with a color token", () => {
  const css = fs.readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
  const names = (prefix: string) => new Set([...css.matchAll(new RegExp(`--${prefix}-([a-z0-9-]+?)(?:--[a-z-]+)?:`, "g"))].map((match) => match[1]));
  const colors = names("color");
  // Tailwind resolves text-<name> to the color when both exist, so the size never applies.
  assert.deepEqual([...names("text")].filter((name) => colors.has(name)), []);
});
