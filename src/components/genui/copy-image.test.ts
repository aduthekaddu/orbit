import assert from "node:assert/strict";
import { test } from "node:test";
import { localFragments, svgMarkup, type SvgNode } from "./copy-image";

const HOSTILE = ["<img src=x onerror=alert(1)>", '"><svg onload=x>', "javascript:alert(1)", "</text><script>"];
const decode = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

function figure(title: string): SvgNode {
  return {
    tag: "svg",
    attrs: { width: "320", height: "120", viewBox: "0 0 320 120" },
    children: [
      { tag: "text", attrs: { x: "0", y: "20", style: "font-size:14px;fill:rgb(238, 236, 230)" }, children: [title] },
      { tag: "path", attrs: { d: "M0,100L320,40", onload: "alert(1)", href: "javascript:alert(1)" }, children: [] },
      { tag: "script", attrs: {}, children: ["alert(1)"] },
      { tag: "foreignObject", attrs: {}, children: [{ tag: "div", attrs: {}, children: ["x"] }] },
      { tag: "a", attrs: { href: "https://example.com" }, children: [{ tag: "text", attrs: {}, children: ["link"] }] },
    ],
  };
}

test("Copy image writes a figure's text as text, whatever the model put in it", () => {
  for (const hostile of HOSTILE) {
    const markup = svgMarkup(figure(hostile));
    assert.ok(markup.startsWith("<svg"), `expected an svg document, got ${JSON.stringify(markup.slice(0, 40))}`);
    const texts = [...markup.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => decode(match[1]));
    assert.deepEqual(texts, [hostile]);
  }
});

test("Copy image keeps no script, no link, no event handler and no foreign namespace", () => {
  const markup = svgMarkup(figure("Title"));
  assert.doesNotMatch(markup, /<script|<foreignObject|<a[\s>]|<div/);
  assert.doesNotMatch(markup, /\bhref=|\bonload=|\bon[a-z]+=/);
  const namespaces = [...markup.matchAll(/xmlns(?::\w+)?="([^"]*)"/g)].map((match) => match[1]);
  assert.deepEqual(namespaces, ["http://www.w3.org/2000/svg"]);
});

test("attribute values are escaped, so a value cannot close its quote", () => {
  const markup = svgMarkup({ tag: "svg", attrs: { "aria-label": '"><script>alert(1)</script>' }, children: [] });
  assert.doesNotMatch(markup, /<script/);
  assert.match(markup, /aria-label="&quot;&gt;&lt;script&gt;/);
});

test("text and the elements inside it keep their order: 1<tspan>,</tspan>234 reads 1,234", () => {
  const number: SvgNode = { tag: "text", attrs: {}, children: ["1", { tag: "tspan", attrs: {}, children: [","] }, "234"] };
  const markup = svgMarkup({ tag: "svg", attrs: {}, children: [number] });
  assert.match(markup, /<text>1<tspan>,<\/tspan>234<\/text>/);
});

test("a style keeps its other declarations when one holds a URL that leaves the drawing", () => {
  const style = "fill:url(https://example.com/x.svg#a);stroke:rgb(1, 2, 3);stroke-width:2px;fill-opacity:0.5";
  const markup = svgMarkup({ tag: "svg", attrs: {}, children: [{ tag: "path", attrs: { d: "M0,0", style }, children: [] }] });
  assert.doesNotMatch(markup, /example\.com/);
  assert.match(markup, /style="[^"]*stroke:rgb\(1, 2, 3\);stroke-width:2px;fill-opacity:0\.5/);
});

test("a pattern fill that points into the drawing stays, however the browser spells the URL", () => {
  const page = "http://127.0.0.1:3248/c/abc?new#top";
  const computed = 'fill:url("http://127.0.0.1:3248/c/abc?new#bar-hatch-x1");stroke:rgb(1, 2, 3)';
  const local = localFragments(computed, page);
  assert.equal(local, 'fill:url(#bar-hatch-x1);stroke:rgb(1, 2, 3)');
  const markup = svgMarkup({ tag: "svg", attrs: {}, children: [{ tag: "path", attrs: { d: "M0,0", style: local }, children: [] }] });
  assert.match(markup, /style="fill:url\(#bar-hatch-x1\);stroke:rgb\(1, 2, 3\)"/);
  const foreign = 'fill:url("https://example.com/c/abc?new#bar-hatch-x1")';
  assert.equal(localFragments(foreign, page), foreign);
});
