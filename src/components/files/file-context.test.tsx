import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { FileContext } from "@/lib/files/limits";
import { earlierLine, FileContextLine, outcomeLine } from "./file-context";

test("a shortened text file says how much of it the model got", () => {
  assert.equal(outcomeLine({ id: "a", name: "build.log", kind: "text", status: "included", includedChars: 100_000, totalChars: 240_000 }), "build.log: 100,000 of 240,000 characters included");
  assert.equal(outcomeLine({ id: "a", name: "notes.md", kind: "text", status: "included", includedChars: 12, totalChars: 12 }), null);
});

test("each omission names the file and the reason", () => {
  assert.equal(outcomeLine({ id: "b", name: "chart.png", kind: "image", status: "omitted", reason: "unsupported" }), "chart.png left out: this model can't read this kind of file");
  assert.equal(outcomeLine({ id: "c", name: "old.pdf", kind: "pdf", status: "omitted", reason: "deleted" }), "old.pdf left out: file deleted");
  assert.equal(earlierLine({ included: 3, partial: 0, omitted: 0 }), null);
  assert.equal(earlierLine({ included: 0, partial: 1, omitted: 0, budgetPartial: 0 }), null);
  assert.equal(earlierLine({ included: 3, partial: 0, omitted: 2 }), "Earlier files: 2 left out");
  assert.equal(earlierLine({ included: 3, partial: 1, omitted: 2 }), "Earlier files: 1 shortened, 2 left out");
});

test("the reply shows only what was cut, and ignores a part it cannot read", () => {
  const data: FileContext = {
    current: [
      { id: "a", name: "build.log", kind: "text", status: "included", includedChars: 100_000, totalChars: 240_000 },
      { id: "b", name: "chart.png", kind: "image", status: "included" },
    ],
    earlier: { included: 0, partial: 1, omitted: 0 },
  };
  const html = renderToStaticMarkup(<FileContextLine type="data" name="file-context" data={data} status={{ type: "complete" }} />);
  assert.match(html, /build\.log: 100,000 of 240,000 characters included/);
  assert.match(html, /Earlier files: 1 shortened/);
  assert.doesNotMatch(html, /chart\.png/);
  assert.equal(renderToStaticMarkup(<FileContextLine type="data" name="file-context" data={{ current: "nope" }} status={{ type: "complete" }} />), "");
});
