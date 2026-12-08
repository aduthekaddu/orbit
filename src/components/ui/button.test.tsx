import assert from "node:assert/strict";
import test from "node:test";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "./button";

// The button is the prototype's .btn, .text-btn and .icon-btn (proto/core/css/base.css): a variant paints it, a size
// boxes it. Rendered to markup, its classes are what a reader of the page gets, so these tests read them.

type Props = { variant?: string; size?: string; className?: string };

function classesOf(props: Props) {
  const html = renderToStaticMarkup(<Button {...(props as ComponentProps<typeof Button>)}>Go</Button>);
  const match = /class="([^"]*)"/.exec(html);
  assert.ok(match, html);
  assert.match(html, /data-slot="button"/);
  return new Set(match[1].split(/\s+/));
}

// Classes with no state or media prefix: what the button looks like at rest.
const atRest = (classes: Set<string>) => [...classes].filter((name) => !name.includes(":"));
const fillAtRest = (classes: Set<string>) => atRest(classes).filter((name) => /^bg-/.test(name));
// A class that applies `utility` on hover, whatever guards (not-disabled and the like) sit between.
const onHover = (classes: Set<string>, utility: string) => [...classes].some((name) => name.startsWith("hover:") && name.endsWith(`:${utility}`));

test("each size has the prototype's height: 32 for default and sm, 28 for xs, 32 and 28 square for icon and icon-sm", () => {
  const heights: [string, string][] = [
    ["default", "h-8"],
    ["sm", "h-8"],
    ["xs", "h-7"],
    ["icon", "size-8"],
    ["icon-sm", "size-7"],
  ];
  for (const [size, height] of heights) assert.ok(classesOf({ size }).has(height), `${size} lacks ${height}: ${[...classesOf({ size })].join(" ")}`);
});

test("default, outline and secondary are the neutral .btn: the hover fill, a hairline ring and ink, with the pressed fill on hover", () => {
  for (const variant of ["default", "outline", "secondary"]) {
    const classes = classesOf({ variant });
    assert.deepEqual(fillAtRest(classes), ["bg-fill-hover"], `${variant}: ${[...classes].join(" ")}`);
    for (const name of ["inset-ring", "inset-ring-line", "text-foreground"]) assert.ok(classes.has(name), `${variant} lacks ${name}`);
    assert.ok(onHover(classes, "bg-fill-press"), `${variant} has no pressed fill on hover`);
  }
});

test("destructive is .btn.danger: the neutral fill with the error color as text", () => {
  const classes = classesOf({ variant: "destructive" });
  assert.deepEqual(fillAtRest(classes), ["bg-fill-hover"]);
  assert.ok(classes.has("text-destructive"));
  assert.ok(!classes.has("text-foreground"));
});

test("primary is the accent fill with its own ink, for Send", () => {
  const classes = classesOf({ variant: "primary", size: "icon" });
  assert.deepEqual(fillAtRest(classes), ["bg-brand"], [...classes].join(" "));
  assert.ok(classes.has("text-on-brand"));
  assert.ok(classes.has("size-8"));
});

test("ghost is the quiet .text-btn and .icon-btn: no fill at rest, secondary ink, the hover fill and ink on hover", () => {
  for (const size of ["xs", "icon", "default"]) {
    const classes = classesOf({ variant: "ghost", size });
    assert.deepEqual(fillAtRest(classes), [], `${size}: ${[...classes].join(" ")}`);
    assert.ok(classes.has("text-muted-foreground"), `${size} lacks text-muted-foreground`);
    for (const utility of ["bg-fill-hover", "text-foreground"]) assert.ok(onHover(classes, utility), `${size} has no ${utility} on hover`);
  }
  assert.ok(classesOf({ variant: "ghost", size: "xs" }).has("text-meta"), "a ghost xs button is 12.5/16");
});

test("a caller's size, color and width win over the button's own", () => {
  const merged = (variant: Parameters<typeof buttonVariants>[0], caller: string) => new Set(cn(buttonVariants(variant), caller).split(/\s+/));
  const tall = merged({ size: "xs" }, "h-11");
  assert.ok(tall.has("h-11") && !tall.has("h-7"), [...tall].join(" "));
  const red = merged({ variant: "default" }, "text-destructive");
  assert.ok(red.has("text-destructive") && !red.has("text-foreground"), [...red].join(" "));
  const wide = merged({ variant: "outline", size: "sm" }, "w-full");
  assert.ok(wide.has("w-full") && wide.has("h-8"), [...wide].join(" "));
  const square = merged({ variant: "ghost", size: "icon" }, "size-11");
  assert.ok(square.has("size-11") && !square.has("size-8"), [...square].join(" "));
  const quiet = merged({ variant: "ghost", size: "xs" }, "text-sm");
  assert.ok(quiet.has("text-sm") && !quiet.has("text-meta"), [...quiet].join(" "));
});
