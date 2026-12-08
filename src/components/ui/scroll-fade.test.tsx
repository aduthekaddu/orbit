import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ScrollFade } from "./scroll-fade";

function overlays(html: string) {
  return [...html.matchAll(/<div aria-hidden="true" class="([^"]*)"/g)].map((match) => match[1]);
}

test("each edge fade takes the container's corner radius, so a rounded well keeps its corners while a fade shows", () => {
  for (const axis of ["x", "y"] as const) {
    const html = renderToStaticMarkup(
      <ScrollFade axis={axis} fade="var(--bg-sunken)" className="rounded-md bg-sunken">
        <p>content</p>
      </ScrollFade>,
    );
    const fades = overlays(html);
    assert.equal(fades.length, 2, axis);
    for (const classes of fades) assert.match(classes, /\brounded-\[inherit\]/, `${axis}: ${classes}`);
  }
});

test("the side fades are the prototype table's 44px fades, and every fade shows and hides over a motion token", () => {
  const sides = overlays(renderToStaticMarkup(<ScrollFade axis="x" fade="var(--bg-sunken)"><p>content</p></ScrollFade>));
  for (const classes of sides) assert.match(classes, /(^|\s)w-11(\s|$)/, classes);
  for (const axis of ["x", "y"] as const) {
    for (const classes of overlays(renderToStaticMarkup(<ScrollFade axis={axis} fade="var(--bg-raised)"><p>content</p></ScrollFade>))) {
      assert.match(classes, /(^|\s)duration-\(--dur-[\w-]+\)(\s|$)/, `${axis}: ${classes}`);
      assert.doesNotMatch(classes, /(^|\s)duration-\d+(\s|$)/, `${axis}: ${classes}`);
    }
  }
});
