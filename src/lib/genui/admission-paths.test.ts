import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { asSchema } from "ai";
import type { Spec } from "@json-render/core";
import { ReadOnlyWidget, RenderUiPart } from "../../components/genui/render-ui";
import { publicWidget } from "../share/snapshot";
import { parseRenderSpec } from "./spec";
import { renderUiTool } from "./tool";

// Every way a spec enters Orbit runs the admission gate first, so no path can draw what the gate refuses. Each path
// gets a decoded object, never a string, so none of them can lean on a JSON.parse of its own.

/** 8 layers of three cards, each listing all three of the next: depth 8, but 3,280 drawn nodes (#407). */
function diamond() {
  const elements: Record<string, unknown> = {};
  const name = (layer: number, i: number) => `d${layer}_${i}`;
  elements[name(0, 0)] = { type: "Card", props: { title: "Layer 1" }, children: [0, 1, 2].map((j) => name(1, j)) };
  for (let layer = 1; layer < 8; layer++) {
    for (let i = 0; i < 3; i++) {
      elements[name(layer, i)] = layer === 7
        ? { type: "Text", props: { content: `Leaf ${i}` }, children: [] }
        : { type: "Card", props: { title: `Layer ${layer + 1}` }, children: [0, 1, 2].map((j) => name(layer + 1, j)) };
    }
  }
  return { root: name(0, 0), elements };
}

/** Nested cards with text, deeper than the 8 a model's call may nest: the code before figures stored and drew it. */
function deepCards() {
  const elements: Record<string, unknown> = {};
  for (let i = 0; i < 12; i++) elements[`c${i}`] = i === 11 ? { type: "Text", props: { content: "Deep text" }, children: [] } : { type: "Card", props: { title: `Card ${i}` }, children: [`c${i + 1}`] };
  return { root: "c0", elements };
}

const drawnTitles = /Layer 2|Card 3|Deep text|Leaf 0/;

type Path = { name: string; stored: boolean; admits: (spec: Record<string, unknown>) => Promise<string | null> };

const paths: Path[] = [
  {
    name: "tool execution",
    stored: false,
    async admits(spec) {
      const checked = await asSchema(renderUiTool.inputSchema).validate?.(spec);
      const value = checked?.success ? checked.value : spec;
      const result = await (renderUiTool.execute as (input: unknown, options: unknown) => Promise<{ ok: boolean; spec?: Spec }>)(value, { toolCallId: "t", messages: [], context: {} });
      return result.ok ? `accepted ${Object.keys(result.spec?.elements ?? {}).length} elements` : null;
    },
  },
  {
    name: "parseRenderSpec",
    stored: true,
    async admits(spec) {
      const result = parseRenderSpec(spec, "stored");
      return result.ok ? "accepted" : null;
    },
  },
  {
    name: "publicWidget",
    stored: true,
    async admits(spec) {
      return publicWidget({ ok: true, spec }) ? "published" : null;
    },
  },
  {
    name: "the RenderUiPart parse",
    stored: true,
    async admits(spec) {
      const html = renderToStaticMarkup(createElement(RenderUiPart, {
        type: "tool-call", toolCallId: "t", toolName: "render_ui", args: spec, argsText: "", status: { type: "complete" },
        result: { ok: true, spec }, addResult: () => {}, resume: () => {}, respondToApproval: async () => {},
      } as never));
      return drawnTitles.test(html) || !/data-genui-state="refused"/.test(html) ? "drew it" : null;
    },
  },
  {
    name: "ReadOnlyWidget",
    stored: true,
    async admits(spec) {
      const html = renderToStaticMarkup(createElement(ReadOnlyWidget, { spec: spec as unknown as Spec }));
      return drawnTitles.test(html) || !/data-genui-state="refused"/.test(html) ? "drew it" : null;
    },
  },
];

for (const path of paths) {
  test(`entry path '${path.name}' refuses a decoded diamond of 3,280 drawn nodes`, async () => {
    const accepted = await path.admits(diamond());
    assert.equal(accepted, null, `entry path '${path.name}' accepted a decoded diamond of 3,280 drawn nodes (${accepted})`);
  });

  if (!path.stored) {
    test(`entry path '${path.name}' refuses a model's chain of cards deeper than 8`, async () => {
      const accepted = await path.admits(deepCards());
      assert.equal(accepted, null, `entry path '${path.name}' accepted a chain of 12 cards (${accepted})`);
    });
    continue;
  }
  test(`entry path '${path.name}' keeps a stored chain of 12 cards, which the code before figures drew`, async () => {
    const accepted = await path.admits(deepCards());
    assert.notEqual(accepted, null, `entry path '${path.name}' refused a stored chain of 12 cards`);
  });
}
