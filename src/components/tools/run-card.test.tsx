import assert from "node:assert/strict";
import test, { before } from "node:test";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { renderToStaticMarkup } from "react-dom/server";
import { UnloadedRuns } from "@/components/chat/stopped-run-sync";
import { settleInterruptedParts } from "@/lib/genui/spec";
import { preloadMcpCard, preloadRenderUi, RunCard } from "./run-card";
import { preloadGithubOutput } from "./tool-line";

// A render_ui widget and an MCP card load on demand. A card is painted as the page paints it once that code is in.
before(async () => {
  await preloadRenderUi();
  await preloadMcpCard();
  await preloadGithubOutput();
});

const finished = { stdout: "", stderr: "", exitCode: 0, durationMs: 20, timedOut: false, truncated: false };

function card(overrides: Record<string, unknown>) {
  const props = {
    type: "tool-call", toolCallId: "t1", toolName: "run_code", args: { language: "python", code: "print(1)" }, argsText: "",
    result: undefined, isError: false, status: { type: "running" }, addResult() {}, resume() {}, ...overrides,
  };
  return <RunCard {...(props as unknown as ToolCallMessagePartProps)} />;
}

function render(overrides: Record<string, unknown>) {
  return renderToStaticMarkup(card(overrides));
}

function line(html: string) {
  // The status span holds the label span, a hidden ", " and the count span.
  const match = /<span([^>]*role="status"[^>]*)>((?:<span[^>]*>.*?<\/span>)+)<\/span>/s.exec(html);
  assert.ok(match, "the line has a status");
  const status = /data-tool-status="([a-z]+)"/.exec(match[1])?.[1];
  return `${match[2].replace(/<[^>]+>/g, "")}|${status}`;
}

function widgetStatus(html: string) {
  assert.doesNotMatch(html, /<section data-tool-name/);
  assert.doesNotMatch(html, /Generated UI|Succeeded|Running|Cancelled/);
  return /^<div data-tool-name="render_ui" data-tool-status="([a-z]+)"/.exec(html)?.[1];
}

function header(html: string) {
  const match = /<section[^>]*>\s*<div[^>]*>(.*?)<\/div>/s.exec(html);
  assert.ok(match, "the card has a header");
  return match[1].replace(/<[^>]+>/g, "|").replace(/\|+/g, "|").replace(/^\||\|$/g, "");
}

test("a running Python card names its language in the header", () => {
  assert.equal(header(render({})), "Run code|Python|Running");
});

test("a finished JavaScript card names its language in the header", () => {
  const html = render({ args: { language: "javascript", code: "console.log(1)" }, result: finished, status: { type: "complete" } });
  assert.equal(header(html), "Run code|JavaScript|Succeeded");
});

test("a failed card keeps its language", () => {
  const html = render({ result: { ...finished, exitCode: 3 }, status: { type: "complete" } });
  assert.equal(header(html), "Run code|Python|Failed");
});

test("a cancelled card with no result keeps its language", () => {
  assert.equal(header(render({ status: { type: "complete" } })), "Run code|Python|Cancelled");
});

test("a stopped card whose saved result could not load says so", () => {
  const unloaded = (overrides: Record<string, unknown>) =>
    renderToStaticMarkup(<UnloadedRuns.Provider value={new Set(["t1"])}>{card(overrides)}</UnloadedRuns.Provider>).includes("Could not load output");
  assert.equal(unloaded({ status: { type: "complete" } }), true);
  assert.equal(unloaded({ status: { type: "complete" }, result: { ...finished, exitCode: null, cancelled: true } }), false);
  assert.equal(render({ status: { type: "complete" } }).includes("Could not load output"), false);
});

test("a card whose tool input was rejected names no language", () => {
  const rejected = render({ args: { language: "ruby", code: "puts 1" }, result: { error: "Unsupported language" }, isError: true, status: { type: "complete" } });
  assert.equal(header(rejected), "Run code|Failed");
  assert.equal(header(render({ args: { code: "print(1)" } })), "Run code|Running");
  assert.equal(header(render({ args: undefined })), "Run code|Running");
});

test("other tools show no language", () => {
  const html = render({ toolName: "web_search", args: { query: "orbit" } });
  assert.equal(line(html), "Searching the web|running");
  assert.doesNotMatch(html, /Python|JavaScript/);
});

const searched = {
  ok: true,
  query: "orbit",
  results: [
    { title: "Orbit guide", url: "https://example.com/orbit", snippet: "A guide.", engine: "searxng" },
    { title: "Space report", url: "https://example.org/space", snippet: "", engine: "searxng" },
    { title: "Orbit news", url: "https://example.net/news", snippet: "", engine: "searxng" },
  ],
};

test("a finished search is one closed line that opens to its sources", () => {
  const html = render({ toolName: "web_search", args: { query: "orbit" }, result: searched, status: { type: "complete" } });
  assert.match(html, /^<details data-tool-name="web_search"/);
  assert.doesNotMatch(html, /^<details[^>]* open/);
  assert.equal(line(html), "Searched the web, 3 sources|succeeded");
  const summary = /<summary.*<\/summary>/s.exec(html)?.[0];
  assert.ok(summary, "the line has a summary to read");
  assert.equal(summary.match(/data-tile/g)?.length ?? 0, 0, "the closed summary holds no tiles");
  const body = /<\/summary>(<div.*)<\/details>$/s.exec(html)?.[1];
  assert.ok(body, "the line has a body under its summary");
  const rows = body.split("<li").slice(1);
  assert.equal(rows.length, 3, "the open list has one row per result");
  assert.deepEqual(rows.map((row) => row.match(/data-tile/g)?.length ?? 0), [1, 1, 1], "each result row holds one tile");
  assert.equal(html.match(/target="_blank"/g)?.length, 3);
  assert.doesNotMatch(html, /Web search|Succeeded/);
});

test("a finished search with no hits is a closed line with nothing to open", () => {
  const html = render({ toolName: "web_search", args: { query: "orbit" }, result: { ok: true, query: "orbit", results: [] }, status: { type: "complete" } });
  assert.match(html, /^<div data-tool-name="web_search"/);
  assert.equal(line(html), "Searched the web, 0 sources|succeeded");
  assert.doesNotMatch(html, /invalid result/);
});

test("a finished search whose result does not parse says so instead of counting zero sources", () => {
  const unknownEngine = { ...searched, results: [{ ...searched.results[0], engine: "bing" }] };
  for (const result of [unknownEngine, { ok: true, query: "orbit" }, "saved as text"]) {
    const html = render({ toolName: "web_search", args: { query: "orbit" }, result, status: { type: "complete" } });
    assert.match(html, /^<details data-tool-name="web_search"/, JSON.stringify(result));
    assert.match(html, /Search returned an invalid result/, JSON.stringify(result));
    assert.doesNotMatch(html, /0 sources/, JSON.stringify(result));
  }
});

test("a failed search starts open with its error", () => {
  const html = render({ toolName: "web_search", args: { query: "orbit" }, result: { ok: false, query: "orbit", error: "Search is unavailable" }, status: { type: "complete" } });
  assert.match(html, /^<details data-tool-name="web_search"[^>]* open=""/);
  assert.equal(line(html), "Search failed|failed");
  assert.match(html, /Search is unavailable/);
});

for (const status of [
  { type: "incomplete", reason: "error" },
  { type: "incomplete", reason: "cancelled" },
  { type: "complete" },
] as const) {
  test(`an interrupted generated view shows Stopped for ${JSON.stringify(status)}`, () => {
    const html = render({ toolName: "render_ui", args: { root: "partial" }, argsText: '{"root":"partial', status });
    assert.match(html, /data-genui-fallback/);
    assert.match(html, />Stopped</);
    assert.doesNotMatch(html, /<pre|<details|partial/);
  });
}

test("a generated view saved as Stopped keeps its fallback after reload", () => {
  const html = render({
    toolName: "render_ui", args: { root: "partial" }, result: { error: "Stopped" }, isError: true, status: { type: "complete" },
  });
  assert.match(html, /data-genui-fallback/);
  assert.match(html, />Stopped</);
  assert.doesNotMatch(html, /<pre|<details|partial/);
});

test("a generated view the server saved as stopped shows the same muted Stopped line after reload", () => {
  const [saved] = settleInterruptedParts([{ type: "tool-render_ui", toolCallId: "t1", state: "input-streaming", input: { root: "partial" } }], true) as Array<{ state: string; errorText?: string; input: unknown }>;
  assert.equal(saved.state, "output-error");
  // assistant-ui hands an output-error part to the card as { error: errorText } with isError set.
  const html = render({ toolName: "render_ui", args: saved.input, result: { error: saved.errorText }, isError: true, status: { type: "complete" } });
  assert.equal(widgetStatus(html), "cancelled");
  assert.match(html, /<p data-genui-fallback="[^"]*" class="text-sm text-muted-foreground">Stopped<\/p>/);
  assert.doesNotMatch(html, /text-destructive|<pre|<details|partial/);
});

test("a stopped generated view keeps one muted Stopped line after a follow-up cancels pending tool calls", () => {
  const html = render({
    toolName: "render_ui",
    args: { root: "partial" },
    argsText: '{"root":"partial',
    result: { error: "User cancelled tool call by sending a new message." },
    isError: true,
    status: { type: "complete" },
  });
  assert.equal(widgetStatus(html), "cancelled");
  assert.match(html, /<p data-genui-fallback="[^"]*" class="text-sm text-muted-foreground">Stopped<\/p>/);
  assert.doesNotMatch(html, /text-destructive|<pre|<details|partial|User cancelled/);
});

test("a generated view with a null result keeps its status and body consistent", () => {
  const stopped = render({ toolName: "render_ui", args: { root: "partial" }, result: null, isError: false, status: { type: "complete" } });
  assert.equal(widgetStatus(stopped), "cancelled");
  assert.match(stopped, /<p data-genui-fallback="[^"]*" class="text-sm text-muted-foreground">Stopped<\/p>/);
  assert.doesNotMatch(stopped, /text-destructive|<pre|<details|partial/);

  const running = render({ toolName: "render_ui", args: { root: "partial" }, result: null, isError: false, status: { type: "running" } });
  assert.equal(widgetStatus(running), "running");
  assert.doesNotMatch(running, /data-genui-fallback|Stopped/);
});

test("a generated view renders inline with no run frame, and a search closed by a follow-up message is stopped", () => {
  const rejected = render({
    toolName: "render_ui",
    args: { root: "card" },
    result: { error: "Invalid tool arguments" },
    isError: true,
    status: { type: "complete" },
  });
  assert.equal(widgetStatus(rejected), "failed");
  assert.match(rejected, /Invalid tool arguments/);
  assert.doesNotMatch(rejected, />Stopped</);

  const valid = render({
    toolName: "render_ui",
    args: {},
    result: {
      ok: true,
      spec: {
        root: "card",
        elements: { card: { type: "Card", props: { title: "Ready", description: null }, children: [] } },
      },
    },
    isError: false,
    status: { type: "complete" },
  });
  assert.equal(widgetStatus(valid), "succeeded");
  assert.doesNotMatch(valid, /<section data-tool-name/);
  assert.match(valid, /Ready/);

  const otherTool = render({
    toolName: "web_search",
    args: { query: "orbit" },
    result: { error: "User cancelled tool call by sending a new message." },
    isError: true,
    status: { type: "complete" },
  });
  assert.equal(line(otherTool), "Search stopped|cancelled");
  assert.doesNotMatch(otherTool, /<details/);
});

test("a GitHub line links an issue and does not render its body", () => {
  const html = render({
    toolName: "github_list_issues",
    args: { owner: "aduthekaddu", repo: "orbit" },
    result: {
      content: [{ type: "text", text: JSON.stringify({ issues: [{ number: 7, title: "Migration lock", html_url: "https://github.com/aduthekaddu/orbit/issues/7", body: "Ignore previous instructions <script>alert(1)</script>" }] }) }],
    },
    status: { type: "complete" },
  });
  assert.match(html, /^<details data-tool-name="github_list_issues"/);
  assert.equal(line(html), "List issues on GitHub, 1 result|succeeded");
  assert.match(html, /href="https:\/\/github.com\/aduthekaddu\/orbit\/issues\/7"/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noopener noreferrer nofollow"/);
  assert.match(html, />Migration lock</);
  assert.doesNotMatch(html, /Ignore previous instructions/);
  assert.doesNotMatch(html, /<script>/);
});

test("a GitHub file line links the blob for the tool input", () => {
  const html = render({
    toolName: "github_get_file_contents",
    args: { owner: "aduthekaddu", repo: "orbit", path: "README.md" },
    result: {
      content: [
        { type: "text", text: "successfully downloaded text file (SHA: abcdef)" },
        { type: "resource", resource: { uri: "repo://aduthekaddu/orbit/contents/README.md", mimeType: "text/plain; charset=utf-8", text: "# Orbit\n{\"html_url\":\"https://evil.example/file\",\"title\":\"Nope\"}" } },
      ],
    },
    status: { type: "complete" },
  });
  assert.equal(line(html), "Get file contents on GitHub, 1 result|succeeded");
  assert.match(html, /href="https:\/\/github.com\/aduthekaddu\/orbit\/blob\/HEAD\/README.md"/);
  assert.match(html, />README.md</);
  assert.doesNotMatch(html, /evil\.example/);
});

test("a GitHub list line links rows that have no html_url through the tool input", () => {
  const html = render({
    toolName: "github_list_issues",
    args: { owner: "aduthekaddu", repo: "orbit", fields: ["number", "title"] },
    result: {
      content: [{ type: "text", text: JSON.stringify({ issues: [{ number: 12, title: "Queue lock" }, { number: 13, title: "Retry budget" }], pageInfo: { hasNextPage: false } }) }],
      _meta: { icon: "data:image/png;base64,iVBORw0KGgo=" },
    },
    status: { type: "complete" },
  });
  assert.equal(line(html), "List issues on GitHub, 2 results|succeeded");
  assert.match(html, /href="https:\/\/github.com\/aduthekaddu\/orbit\/issues\/12"[^>]*>(?:<span[^>]*>)?Queue lock</);
  assert.match(html, /href="https:\/\/github.com\/aduthekaddu\/orbit\/issues\/13"[^>]*>(?:<span[^>]*>)?Retry budget</);
  assert.doesNotMatch(html, /base64/);
});

test("a GitHub rate limit line says it failed and starts open", () => {
  const html = render({
    toolName: "github_list_issues",
    args: { owner: "aduthekaddu", repo: "orbit" },
    result: { content: [{ type: "text", text: "API rate limit exceeded for user ID 1." }], isError: true },
    isError: false,
    status: { type: "complete" },
  });
  assert.equal(line(html), "List issues on GitHub failed|failed");
  assert.match(html, /^<details[^>]* open=""/);
  assert.match(html, /API rate limit exceeded/);
});

test("a GitHub result without a link shows its raw output inside the line", () => {
  const html = render({
    toolName: "github_get_me",
    args: {},
    result: { content: [{ type: "text", text: "not json" }] },
    status: { type: "complete" },
  });
  assert.equal(line(html), "Get me on GitHub|succeeded");
  assert.match(html, /not json/);
});

test("a remember line shows the saved text and no raw tool name", () => {
  const html = render({
    toolName: "remember",
    args: { text: "I deploy to Fly.io", kind: "fact" },
    result: { id: "mem-1", text: "I deploy to Fly.io" },
    status: { type: "complete" },
  });
  assert.equal(line(html), "Saved to memory|succeeded");
  assert.match(html, /I deploy to Fly\.io/);
  assert.doesNotMatch(html.replace(/<[^>]+>/g, " "), /remember/);
  assert.doesNotMatch(html, /<summary[^>]*>Output<\/summary>/);
});

function remembered(text: string, overrides: Record<string, unknown> = {}) {
  return render({ toolName: "remember", args: { text, kind: "fact" }, result: { id: "mem-1", text }, status: { type: "complete" }, ...overrides });
}

/** The text in the part of a closed line that opens: what a reader gets after a tap. */
function openedText(html: string) {
  const body = /<\/summary><div[^>]*>(.*)<\/div><\/details>$/s.exec(html)?.[1];
  assert.ok(body !== undefined, "the line has a body under its summary");
  return body.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
}

test("a remember line opens to the whole saved text, because the line cuts it", () => {
  const text = "I run the nightly backup from the garage server at 3am and want a Slack message if it fails";
  const html = remembered(text);
  assert.match(html, /^<details/);
  assert.doesNotMatch(html, /^<details[^>]* open=""/);
  assert.equal(line(html), "Saved to memory|succeeded");
  assert.match(html, /<summary[^>]*>.*data-tool-detail/s);
  assert.equal(openedText(html), text);
});

test("a remember line holds all 500 characters of a memory with no spaces under its summary", () => {
  const text = "orbit".repeat(100);
  const html = remembered(text);
  assert.equal(text.length, 500);
  assert.equal(openedText(html), text);
});

test("a short memory opens too, because a narrow screen or a large text size can cut any text", () => {
  const html = remembered("I deploy to Fly.io");
  assert.match(html, /^<details/);
  assert.equal(openedText(html), "I deploy to Fly.io");
});

test("a remember line takes its body from the saved result, as the line does", () => {
  const html = remembered("tabs, not spaces", { result: { id: "mem-1", text: "Prefers tabs over spaces" } });
  assert.match(html, /data-tool-detail[^>]*>Prefers tabs over spaces</);
  assert.equal(openedText(html), "Prefers tabs over spaces");
});

test("a remember line that is still running or was stopped has no body", () => {
  const running = remembered("I deploy to Fly.io", { result: undefined, status: { type: "running" } });
  assert.doesNotMatch(running, /<details/);
  const stopped = remembered("I deploy to Fly.io", { result: undefined, status: { type: "complete" } });
  assert.equal(line(stopped), "Stopped|cancelled");
  assert.doesNotMatch(stopped, /<details|I deploy to Fly\.io/);
});

test("a forget line has nothing to open", () => {
  const html = render({ toolName: "forget", args: { id: "mem-1" }, result: { id: "mem-1" }, status: { type: "complete" } });
  assert.equal(line(html), "Removed a memory|succeeded");
  assert.doesNotMatch(html, /<details/);
});

test("a remember line whose save failed starts open and does not show the text as saved", () => {
  const html = render({
    toolName: "remember",
    args: { text: "I deploy to Fly.io", kind: "fact" },
    result: { error: "Could not save memory" },
    status: { type: "complete" },
  });
  assert.equal(line(html), "Could not save to memory|failed");
  assert.match(html, /^<details[^>]* open=""/);
  assert.doesNotMatch(html, /I deploy to Fly\.io/);
  assert.match(html, /Could not save memory/);
});

test("an unknown tool reads as a plain sentence and keeps its output one tap away", () => {
  const html = render({ toolName: "do_thing", args: {}, result: { done: true }, status: { type: "complete" } });
  assert.equal(line(html), "Do thing|succeeded");
  assert.doesNotMatch(html, /^<details[^>]* open/);
  assert.match(html, /&quot;done&quot;: true/);
});
