import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ArtifactFrame } from "./artifact-frame";

test("artifact frame permits scripts and grants no other sandbox permissions", () => {
  const markup = renderToStaticMarkup(<ArtifactFrame document="<h1>Artifact</h1>" onError={() => {}} />);
  assert.equal(/\bsandbox="([^"]*)"/.exec(markup)?.[1], "allow-scripts");
  assert.match(markup, /srcDoc=|srcdoc=/);
});

test("a frame URL loads in the same sandbox without an inline document", () => {
  const markup = renderToStaticMarkup(<ArtifactFrame src="/s/token/frame/0" onError={() => {}} />);
  assert.equal(/\bsandbox="([^"]*)"/.exec(markup)?.[1], "allow-scripts");
  assert.equal(/\bsrc="([^"]*)"/.exec(markup)?.[1], "/s/token/frame/0");
  assert.doesNotMatch(markup, /srcdoc=/i);
});
