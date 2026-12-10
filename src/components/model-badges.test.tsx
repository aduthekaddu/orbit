import assert from "node:assert/strict";
import test from "node:test";
import { ImageIcon } from "@phosphor-icons/react";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelBadges } from "./model-badges";

const caps = { images: true, pdf: false, tools: false, reasoning: false, contextTokens: null, efforts: null };
const path = (weight: "regular" | "bold") => renderToStaticMarkup(<ImageIcon weight={weight} />).match(/<path d="([^"]+)"/)?.[1] ?? "";

test("the badges draw regular icons unless a caller asks for bold, so Settings keeps its look", () => {
  assert.notEqual(path("regular"), path("bold"));
  assert.ok(renderToStaticMarkup(<ModelBadges caps={caps} />).includes(path("regular")), "default badges are not regular");
  assert.ok(renderToStaticMarkup(<ModelBadges caps={caps} weight="bold" />).includes(path("bold")), "bold badges are not bold");
});
