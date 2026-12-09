import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PageFrame } from "./page-frame";
import { Row, RowControls, RowShell, RowText } from "./row";
import { Section } from "./section";
import { Status } from "./status";

// The page parts are the prototype's settings page (proto/core/css/settings.css). Their sizes are rules in
// globals.css that the design-pages browse scenario measures; these tests hold the markup those rules read.

test("a page is a scroller with one column that holds the title and the sections, and the shell's pane frame", () => {
  const markup = renderToStaticMarkup(<PageFrame title="Tools"><p>body</p></PageFrame>);
  assert.match(markup, /^<div data-page-frame="true" data-pane-frame="" data-pane-move="half" class="scrollbar-thin"><div data-page-column="true">/);
  assert.match(markup, /<h1 data-page-title="true" class="[^"]*text-h1[^"]*">Tools<\/h1><p>body<\/p>/);
});

test("a row is a hairline row with its label, then its controls at the right", () => {
  const markup = renderToStaticMarkup(<Row id="theme" label="Theme"><button>Dark</button></Row>);
  assert.match(markup, /^<div data-set-row="true">/);
  assert.match(markup, /<label[^>]*data-set-label=""[^>]*>Theme<\/label>/);
  assert.match(markup, /<div data-set-ctl="true"><button>Dark<\/button><\/div>/);
  assert.doesNotMatch(markup, /data-note/, "a row with no note takes 8px, not 10");
});

test("a note puts the label and the note in one text block that shrinks and wraps before the control drops", () => {
  const markup = renderToStaticMarkup(<Row id="host" label="Mock" note="OpenAI-compatible · localhost"><button>Edit</button></Row>);
  assert.match(markup, /data-note=""/);
  assert.match(markup, /<div data-set-text="true"><label[^>]*data-set-label=""[^>]*>Mock<\/label><div data-set-note="true"[^>]*>OpenAI-compatible · localhost<\/div><\/div>/);
});

test("labelledControl false leaves the label with no control to point at", () => {
  const markup = renderToStaticMarkup(<Row id="effort" label="Effort" labelledControl={false}><span>grid</span></Row>);
  assert.doesNotMatch(markup, /\sfor=/);
  assert.match(markup, /id="effort-label"/);
});

test("a field row and a segmented row say how the control drops under the label", () => {
  assert.match(renderToStaticMarkup(<Row id="a" label="A" layout="wide"><input /></Row>), /data-wide=""/);
  assert.match(renderToStaticMarkup(<Row id="b" label="B" layout="segmented"><span /></Row>), /data-seg=""/);
  assert.doesNotMatch(renderToStaticMarkup(<Row id="c" label="C"><span /></Row>), /data-wide|data-seg/);
});

test("a running test makes the row aria-busy, which turns its status dot neutral and breathing", () => {
  assert.match(renderToStaticMarkup(<Row id="m" label="Memory" busy><span /></Row>), /<div data-set-row="true" aria-busy="true">/);
  assert.doesNotMatch(renderToStaticMarkup(<Row id="m" label="Memory"><span /></Row>), /aria-busy/);
});

test("a list row is an li with a title, a note and its controls, and a hover fill when asked", () => {
  const markup = renderToStaticMarkup(
    <RowShell as="li" note hover data-file-row="f1">
      <RowText title="notes.txt" note="1 KB · Jan 2" />
      <RowControls><button>Delete</button></RowControls>
    </RowShell>,
  );
  assert.match(markup, /^<li data-set-row="true" data-note="" data-hover="" data-file-row="f1">/);
  assert.match(markup, /<div data-set-text="true"><span data-set-label="true"[^>]*>notes\.txt<\/span><div data-set-note="true"[^>]*>1 KB · Jan 2<\/div><\/div>/);
  assert.doesNotMatch(markup, /<label/, "a list row's title is not a form label");
});

test("a section is labelled by its heading and may carry one control beside it", () => {
  const plain = renderToStaticMarkup(<Section id="models" heading="Models" headingId="models-heading"><p /></Section>);
  assert.match(plain, /<section id="models" data-set-section="true" aria-labelledby="models-heading" class="min-w-0">/);
  assert.match(plain, /<h2 id="models-heading" data-set-heading="true" class="[^"]*">Models<\/h2>/);
  assert.doesNotMatch(plain, /data-set-head=/);
  const withAction = renderToStaticMarkup(<Section heading="MCP servers" headingId="mcp" action={<button>Add server</button>}><p /></Section>);
  assert.match(withAction, /<div data-set-head="true"><h2[^>]*>MCP servers<\/h2><div data-set-action="true"><button>Add server<\/button><\/div><\/div>/);
  const form = renderToStaticMarkup(<Section as="form" id="github" heading="GitHub" headingId="github-heading"><p /></Section>);
  assert.match(form, /^<form id="github" data-set-section="true" aria-labelledby="github-heading"/);
  const bare = renderToStaticMarkup(<Section><p /></Section>);
  assert.doesNotMatch(bare, /aria-labelledby|<h2/, "a section with no heading names nothing");
});

test("a status is a word after a 6px dot that is hidden from the accessibility tree", () => {
  const working = renderToStaticMarkup(<Status tone="working">Working</Status>);
  assert.match(working, /<span data-slot="status" data-tone="working" class="text-sm"><span aria-hidden="true" data-status-dot="true"><\/span>Working<\/span>/);
  assert.match(renderToStaticMarkup(<Status>Off</Status>), /data-tone="idle"/);
  assert.match(renderToStaticMarkup(<Status tone="unreachable">Failing</Status>), /data-tone="unreachable"/);
  assert.match(renderToStaticMarkup(<Status tone="limited">Text search only</Status>), /data-tone="limited"/);
  assert.match(renderToStaticMarkup(<Status busy>Checking</Status>), /data-busy="true"/);
});
